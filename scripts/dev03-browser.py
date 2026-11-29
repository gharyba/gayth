"""Offline DEV03 Playwright acceptance against the production Next.js build."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import re
import socket
import subprocess
import sys
import tempfile
import time
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright

sys.dont_write_bytecode = True
from browser_auth import BrowserAuth


ROOT = Path(__file__).resolve().parents[1]
OBSERVED = '2026-11-29T08:30'


def node_fixture(script, db, *args):
    result = subprocess.run(['node', f'scripts/{script}.ts', str(db), *args], cwd=ROOT,
                            encoding='utf-8', text=True, capture_output=True)
    if result.returncode:
        raise RuntimeError(result.stderr)
    return json.loads(result.stdout) if result.stdout.strip() else None


def http(origin, path='/api/decision-room', payload=None, *, auth):
    headers = {'Origin': origin, 'Content-Type': 'application/json'}
    headers['Cookie'] = auth.manager_cookie(origin)
    req = Request(origin + path, json.dumps(payload).encode() if payload is not None else None, headers=headers)
    try:
        with urlopen(req, timeout=5) as response:
            return response.status, json.load(response)
    except HTTPError as error:
        with error:
            return error.code, json.load(error)


def read_room(origin, auth):
    status, body = http(origin, auth=auth)
    assert status == 200, (status, body)
    return body


def assert_plan(room, version, selected, spent, slots, budget=300_000):
    plan = room['currentPlan']
    assert plan['version'] == version
    totals = plan['snapshot']
    assert totals['selectedFarmIds'] == selected and totals['spentMillimes'] == spent
    assert totals['slotsUsed'] == len(selected)
    assert plan['limits'] == {'budgetMillimes': budget, 'inspectionSlots': slots}
    return plan


def decision_path(plan):
    return f"/api/decision-room/plans/{plan['planId']}/decision"


def decision_payload(room, outcome='approved', *, acknowledge=False):
    return {'expectedRevision': room['round']['revision'], 'requestId': str(uuid4()), 'decision': outcome,
            'acknowledgedEscalationIds': [row['id'] for row in room['currentPlan']['snapshot']['escalations']
                                         if row['kind'] == 'high'] if acknowledge else [],
            'acknowledgeMissing': acknowledge}


def farm(room, code):
    return next(item for item in room['farms'] if item['farm']['id'] == code)


def open_manager(browser, origin, errors, auth, *, width=1440, height=960):
    page = browser.new_page(viewport={'width': width, 'height': height}, device_scale_factor=1)
    page.set_default_timeout(7000)
    page.on('pageerror', lambda error: errors.append(str(error)))
    auth.login(page, origin, 'RESPONSABLE')
    page.goto(origin + '/decision-room')
    expect(page.get_by_role('heading', name='Planifier les visites')).to_be_visible()
    expect(page.locator('[data-farm-id="D"]')).to_be_visible()
    return page


def screenshot(page, output, name):
    page.evaluate('window.scrollTo(0, 0)')
    page.screenshot(path=str(output / name), full_page=True, animations='disabled')


def recalculate(page):
    action = page.get_by_role('button', name=re.compile(r'^(?:Générer|Recalculer) le plan$'))
    with page.expect_response(lambda r: r.url.endswith('/api/decision-room/plans') and r.request.method == 'POST') as request:
        action.click()
    assert request.value.status == 200, request.value.text()


def refresh(page):
    with page.expect_response(lambda r: r.url.endswith('/api/decision-room') and r.request.method == 'GET') as request:
        page.get_by_role('button', name='Actualiser', exact=True).click()
    assert request.value.status == 200, request.value.text()


def review_dialog(page, version, outcome):
    page.get_by_role('button', name=f'{outcome} V{version}', exact=True).click()
    dialog = page.get_by_role('dialog')
    expect(dialog).to_be_visible()
    expect(dialog.get_by_role('heading', name=f'{outcome} le plan V{version}', exact=True)).to_be_visible()
    return dialog


def acknowledge_dialog(dialog, version):
    confirm = dialog.get_by_role('button', name=f'Confirmer V{version}', exact=True)
    checks = dialog.get_by_role('checkbox').all()
    assert checks, 'approval must require a visible acknowledgment'
    expect(confirm).to_be_disabled()
    for box in checks:
        box.check()
    expect(confirm).to_be_enabled()
    return confirm


def submit_decision(page, button, expected=200):
    with page.expect_response(lambda r: r.url.endswith('/decision') and r.request.method == 'POST') as request:
        button.click()
    assert request.value.status == expected, request.value.text()


def verify_signature(browser, origin, output, errors, auth):
    page = open_manager(browser, origin, errors, auth)
    budget = page.get_by_label('Budget', exact=True)
    slots = page.get_by_label('Créneaux de visite', exact=True)
    b = page.locator('[data-farm-id="B"]')
    d = page.locator('[data-farm-id="D"]')
    expect(page.get_by_text('Scénario simulé', exact=True)).to_be_visible()
    expect(page.get_by_text(re.compile(r'GDA de démonstration.*Fenêtre de 48 h'))).to_be_visible()
    expect(page.locator('.dr-clock').get_by_text(re.compile(r'09:00.*09:00'))).to_be_visible()
    expect(page.get_by_text('Aucun plan généré', exact=False).first).to_be_visible()
    assert read_room(origin, auth)['currentPlan'] is None
    budget.fill('300,0123')
    expect(budget).to_have_attribute('aria-invalid', 'true')
    expect(page.get_by_role('button', name='Générer le plan', exact=True)).to_be_disabled()
    budget.fill('300')
    recalculate(page)
    expect(page.get_by_role('button', name='Approuver V1', exact=True)).to_be_visible()
    v1_room = read_room(origin, auth)
    v1 = assert_plan(v1_room, 1, ['A', 'B'], 280_000, 2)
    assert len(page.locator('[data-farm-id]').all()) == 4
    expect(b.get_by_text('Retenue', exact=True)).to_be_visible()
    expect(page.get_by_text('20 TND restants', exact=True)).to_be_visible()
    expect(d.get_by_text('Accès non confirmé', exact=False).first).to_be_visible()
    screenshot(page, output, '04-decision-room-v1.png')

    proof = b.get_by_role('button', name=re.compile('Voir les preuves'))
    for _ in range(24):
        page.keyboard.press('Tab')
        if proof.evaluate('(node) => document.activeElement === node'):
            break
    assert proof.evaluate('(node) => document.activeElement === node && node.matches(":focus-visible")')
    page.keyboard.press('Enter')
    expect(b.get_by_text('Météo simulée', exact=False).last).to_be_visible()
    screenshot(page, output, '06-explication-des-preuves.png')
    page.keyboard.press('Enter')

    no_ack_status, no_ack = http(origin, decision_path(v1), decision_payload(v1_room), auth=auth)
    assert (no_ack_status, no_ack.get('error')) == (422, 'unacknowledged_escalation')
    first_dialog = review_dialog(page, 1, 'Approuver')
    submit_decision(page, acknowledge_dialog(first_dialog, 1))
    expect(first_dialog).not_to_be_visible()
    assert read_room(origin, auth)['currentPlan']['status'] == 'approved'

    injection_records = []

    def fail_once(route):
        if route.request.method == 'POST' and not injection_records:
            injection_records.append(route.request.post_data_json)
            route.fulfill(status=500, json={'error': 'internal_error'})
        else:
            route.continue_()

    page.route('**/api/decision-room/plans', fail_once)
    slots.fill('1')
    expect(page.get_by_text('À recalculer', exact=False).first).to_be_visible()
    page.get_by_role('button', name='Recalculer le plan', exact=True).click()
    expect(page.get_by_text('Le plan n’a pas pu être recalculé', exact=False).first).to_be_visible()
    expect(slots).to_have_value('1')
    assert read_room(origin, auth)['currentPlan']['planId'] == v1['planId']
    with page.expect_response(lambda r: r.url.endswith('/api/decision-room/plans') and r.request.method == 'POST') as retry:
        page.get_by_role('button', name='Réessayer', exact=True).click()
    assert retry.value.status == 200, retry.value.text()
    assert retry.value.request.post_data_json == injection_records[0]
    page.unroute('**/api/decision-room/plans', fail_once)

    expect(page.get_by_role('button', name='Approuver V2', exact=True)).to_be_visible()
    v2_room = read_room(origin, auth)
    v2 = assert_plan(v2_room, 2, ['A'], 160_000, 1)
    rows = {row['farmId']: row for row in v2['snapshot']['rows']}
    assert rows['B']['eligibility'] == 'eligible' and rows['B']['outcome'] == 'deferred'
    assert any(reason['code'] == 'slot_limit' for reason in rows['B']['reasons'])
    assert rows['D']['urgency']['known'] == 8 and rows['D']['outcome'] == 'ineligible'
    expect(page.get_by_text('140 TND restants', exact=False).first).to_be_visible()
    expect(page.get_by_text('0 créneau disponible', exact=False).first).to_be_visible()
    expect(b.get_by_text('Admissible', exact=True)).to_be_visible()
    expect(b.get_by_text('Différée', exact=True)).to_be_visible()
    proof.click()
    expect(proof).to_have_attribute('aria-expanded', 'true')
    expect(b.get_by_text('Le seul créneau est attribué à A', exact=False).first).to_be_visible()
    proof.click()
    expect(proof).to_have_attribute('aria-expanded', 'false')
    expect(d.get_by_text('Hors plan', exact=True)).to_be_visible()
    screenshot(page, output, '05-decision-room-v2.png')

    status, stale = http(origin, decision_path(v1), decision_payload(v2_room, 'rejected'), auth=auth)
    assert (status, stale.get('error')) == (409, 'stale_plan')
    first_access = page.get_by_role('button', name=re.compile('Vérifier l’accès')).first
    first_access.click()
    expect(d.get_by_label('État de l’accès', exact=True)).to_have_value('unconfirmed')
    screenshot(page, output, '07-escalade-oliveraie-d.png')
    second_dialog = review_dialog(page, 2, 'Approuver')
    expect(second_dialog.get_by_role('checkbox', name=re.compile('cas urgent.*oliveraie D', re.I))).to_be_visible()
    submit_decision(page, acknowledge_dialog(second_dialog, 2))
    expect(second_dialog).not_to_be_visible()
    final_room = read_room(origin, auth)
    assert final_room['currentPlan']['approvalApplicable']
    assert farm(final_room, 'D')['farm']['access'] == 'unconfirmed'
    assert any(item['farmId'] == 'D' and item['kind'] == 'high' for item in final_room['currentPlan']['snapshot']['escalations'])
    older = next(item for item in final_room['history'] if item['planId'] == v1['planId'])
    assert older['decision']['decision'] == 'approved' and not older['approvalApplicable']
    d.get_by_role('button', name=re.compile('Voir les preuves')).click()
    history = page.get_by_text('Historique des versions', exact=True)
    history.click()
    expect(page.get_by_text('Approbation caduque', exact=False).first).to_be_visible()
    expect(page.get_by_text('Approuvé', exact=True).first).to_be_visible()
    screenshot(page, output, '08-v2-approuve.png')
    first_access.click()

    read_failures = []

    def fail_read_once(route):
        if route.request.method == 'GET' and not read_failures:
            read_failures.append(route.request.url)
            route.fulfill(status=500, json={'error': 'internal_error'})
        else:
            route.continue_()

    page.route('**/api/decision-room', fail_read_once)
    budget.fill('100')
    slots.fill('2')
    recalculate(page)
    expect(page.get_by_role('alert').get_by_text('Le plan n’a pas pu être chargé', exact=False)).to_be_visible()
    expect(budget).to_have_value('100')
    expect(slots).to_have_value('2')
    expect(page.get_by_text('Plan proposé · V2', exact=True)).to_be_visible()
    expect(page.get_by_role('button', name='Recalculer le plan', exact=True)).to_be_disabled()
    expect(d.get_by_role('button', name='Enregistrer l’accès', exact=True)).to_be_disabled()
    assert_plan(read_room(origin, auth), 3, ['C'], 90_000, 2, 100_000)
    page.get_by_role('button', name='Réessayer', exact=True).click()
    expect(page.get_by_role('button', name='Rejeter V3', exact=True)).to_be_visible()
    page.unroute('**/api/decision-room', fail_read_once)
    assert_plan(read_room(origin, auth), 3, ['C'], 90_000, 2, 100_000)
    reject_dialog = review_dialog(page, 3, 'Rejeter')
    submit_decision(page, reject_dialog.get_by_role('button', name='Confirmer V3', exact=True))
    expect(reject_dialog).not_to_be_visible()
    assert read_room(origin, auth)['currentPlan']['status'] == 'rejected'

    budget.fill('0')
    recalculate(page)
    expect(page.get_by_role('button', name='Rejeter V4', exact=True)).to_be_visible()
    expect(page.get_by_role('button', name='Approuver V4', exact=True)).to_have_count(0)
    empty_room = read_room(origin, auth)
    empty_plan = assert_plan(empty_room, 4, [], 0, 2, 0)
    status, invalid = http(origin, decision_path(empty_plan), decision_payload(empty_room, acknowledge=True), auth=auth)
    assert (status, invalid.get('error')) == (422, 'empty_plan')

    budget.fill('300')
    slots.fill('0')
    recalculate(page)
    expect(page.get_by_role('button', name='Rejeter V5', exact=True)).to_be_visible()
    slots_room = read_room(origin, auth)
    slots_plan = assert_plan(slots_room, 5, [], 0, 0)

    def race(_):
        return http(origin, decision_path(slots_plan), decision_payload(slots_room, 'rejected'), auth=auth)

    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(race, range(2)))
    assert sorted(status for status, _ in responses) == [200, 409], responses
    assert next(item['error'] for status, item in responses if status == 409) == 'decision_already_recorded'
    refresh(page)

    if not d.get_by_label('État de l’accès', exact=True).is_visible():
        page.get_by_role('button', name=re.compile('Vérifier l’accès')).first.click()
    d.get_by_label('État de l’accès', exact=True).select_option('confirmed')
    with page.expect_response(lambda r: r.url.endswith('/farms/D/access') and r.request.method == 'PATCH') as access:
        d.get_by_role('button', name='Enregistrer l’accès', exact=True).click()
    assert access.value.status == 200, access.value.text()
    expect(d.get_by_text('Admissible', exact=True)).to_be_visible()
    changed = read_room(origin, auth)
    assert changed['currentPlan']['status'] == 'stale' and farm(changed, 'D')['farm']['access'] == 'confirmed'
    slots.fill('2')
    recalculate(page)
    expect(page.get_by_role('button', name='Approuver V6', exact=True)).to_be_visible()
    assert_plan(read_room(origin, auth), 6, ['A', 'D'], 260_000, 2)

    for width in (1280, 768, 360):
        page.set_viewport_size({'width': width, 'height': 900})
        assert page.evaluate('document.documentElement.scrollWidth === innerWidth'), width
        for code in 'ABCD':
            expect(page.locator(f'[data-farm-id="{code}"]')).to_be_visible()
        expect(page.get_by_role('button', name='Approuver V6', exact=True)).to_be_visible()
    mobile_dialog = review_dialog(page, 6, 'Approuver')
    keyboard_focus = set()
    for _ in range(6):
        page.keyboard.press('Tab')
        focus = mobile_dialog.evaluate('''(node) => {
            const active = document.activeElement;
            return active === document.body ? 'browser' : node.contains(active) ? active.textContent.trim() : 'outside';
        }''')
        assert focus != 'outside'
        keyboard_focus.add(focus)
    assert {'Annuler', 'Confirmer V6'} <= keyboard_focus
    mobile_dialog.get_by_role('button', name='Annuler', exact=True).focus()
    page.keyboard.press('Escape')
    expect(mobile_dialog).not_to_be_visible()
    expect(page.get_by_role('button', name='Approuver V6', exact=True)).to_be_focused()
    page.close()
    print('PASS: V1/V2 signature, slot limit, D escalation/access, history, approval/rejection, 100 TND/empty limits, race and retry, 1440/1280/768/360 px.')


def verify_evidence(browser, origin, output, errors, db, auth):
    node_fixture('dev03-browser-fixture', db, 'reset')
    node_fixture('dev02-browser-fixture', db, 'seed')
    manager = open_manager(browser, origin, errors, auth)
    a = manager.locator('[data-farm-id="A"]')
    before = read_room(origin, auth)
    initial = assert_plan(before, 1, ['B'], 120_000, 1)
    assert initial['approvalApplicable'] and farm(before, 'A')['evaluation']['urgency']['known'] == 6
    expect(a.get_by_text(re.compile(r'6\s*/\s*10')).first).to_be_visible()

    fixture = node_fixture('dev02-browser-fixture', db, 'draft', 'correction')
    assert fixture['response']['origin'] == 'structured_fixture' and fixture['response']['provider'] is None
    farmer = browser.new_page(viewport={'width': 360, 'height': 800}, device_scale_factor=2, timezone_id='America/Los_Angeles')
    farmer.set_default_timeout(7000)
    farmer.on('pageerror', lambda error: errors.append(str(error)))

    def fixture_analysis(route):
        assert route.request.post_data_json == {'farmId': 'A', 'text': fixture['text']}
        route.fulfill(status=200, json=fixture['response'])

    farmer.route('**/api/reports/analyze', fixture_analysis)
    auth.login(farmer, origin, 'AGRICULTEUR')
    farmer.goto(origin + '/signalement')
    farmer.get_by_label('Exploitation', exact=True).select_option('A')
    editor = farmer.get_by_label('Votre observation', exact=True)
    editor.fill(fixture['text'])
    assert editor.evaluate('(el) => getComputedStyle(el).direction') == 'rtl'
    screenshot(farmer, output, '01-signalement-arabe-tunisien.png')
    farmer.get_by_role('button', name='Analyser mon observation', exact=True).click()
    expect(farmer.get_by_text('Données de test structurées', exact=True)).to_be_visible()
    assert farmer.locator('blockquote').inner_text() == fixture['text']
    screenshot(farmer, output, '02-interpretation-donnees-de-test.png')
    refresh(manager)
    during_draft = read_room(origin, auth)
    assert during_draft['round']['revision'] == before['round']['revision']
    assert during_draft['currentPlan'] == initial
    assert farm(during_draft, 'A')['evaluation']['urgency']['known'] == 6

    farmer.get_by_label('Date et heure d’observation').fill(OBSERVED)
    farmer.get_by_label('État du signalement').select_option('confirmed_signals')
    with farmer.expect_response(lambda r: r.url.endswith('/api/reports') and r.request.method == 'POST') as submission:
        farmer.get_by_role('button', name='Confirmer et envoyer', exact=True).click()
    assert submission.value.status == 200, submission.value.text()
    expect(farmer.get_by_role('heading', name='Signalement transmis', exact=True)).to_be_visible()
    screenshot(farmer, output, '03-signalement-confirme.png')
    farmer.close()

    refresh(manager)
    expect(manager.get_by_text('Approbation caduque', exact=False).first).to_be_visible()
    expect(a.get_by_text(re.compile(r'10\s*/\s*10')).first).to_be_visible()
    stale = read_room(origin, auth)
    confirmed = farm(stale, 'A')
    assert confirmed['assessment']['text'] == fixture['text'] and confirmed['assessment']['draftOrigin'] == 'structured_fixture'
    assert stale['currentPlan']['status'] == 'stale' and confirmed['evaluation']['urgency']['known'] == 10
    assert stale['round']['revision'] == before['round']['revision'] + 1
    a.get_by_role('button', name=re.compile('Voir les preuves')).click()
    expect(a.get_by_text(fixture['text'], exact=True)).to_be_visible()
    recalculate(manager)
    expect(manager.get_by_role('button', name='Approuver V2', exact=True)).to_be_visible()
    after = read_room(origin, auth)
    assert assert_plan(after, 2, ['A'], 160_000, 1)['status'] == 'pending'
    assert after['history'][-1]['decision']['decision'] == 'approved'
    manager.close()
    print('PASS: real farmer submission → stale manager approval → A 6 to 10 and B to A → V2 pending human decision. Extraction labeled structured fixture.')


def verify_expiry(browser, origin, errors, db, auth):
    node_fixture('dev03-browser-fixture', db, 'reset')
    node_fixture('dev03-browser-fixture', db, 'seed-evidence-edge-cases')
    page = open_manager(browser, origin, errors, auth)
    c = page.locator('[data-farm-id="C"]')
    c.get_by_role('button', name=re.compile('Voir les preuves')).click()
    expect(c.get_by_text('Date inconnue', exact=True)).to_be_visible()
    c.get_by_role('button', name=re.compile('Voir les preuves')).click()
    recalculate(page)
    expect(page.get_by_role('button', name='Approuver V1', exact=True)).to_be_visible()
    before = read_room(origin, auth)
    assert farm(before, 'A')['evaluation']['evidence']['assessmentStatus'] == 'fresh'
    assert farm(before, 'C')['evaluation']['evidence']['assessmentStatus'] == 'missing_time'
    assert farm(before, 'C')['evaluation']['urgency']['components']['field']['known'] is None
    review_dialog(page, 1, 'Approuver')
    old_dialog = page.get_by_role('dialog')
    confirm = acknowledge_dialog(old_dialog, 1)
    node_fixture('dev03-browser-fixture', db, 'expire-seed-evidence')
    submit_decision(page, confirm, expected=409)
    expect(old_dialog).not_to_be_visible()
    expect(page.get_by_text('Le plan V1 a expiré', exact=False).first).to_be_visible()
    expired = read_room(origin, auth)
    assert expired['round']['revision'] == before['round']['revision']
    assert expired['currentPlan']['status'] == 'stale'
    assert farm(expired, 'A')['evaluation']['evidence']['assessmentStatus'] == 'stale'
    a = page.locator('[data-farm-id="A"]')
    a.get_by_role('button', name=re.compile('Voir les preuves')).click()
    expect(a.get_by_text(re.compile('Expirée|Expiré')).first).to_be_visible()
    recalculate(page)
    expect(page.get_by_role('button', name='Approuver V2', exact=True)).to_be_visible()
    recalculated = read_room(origin, auth)
    plan = assert_plan(recalculated, 2, ['A', 'B'], 280_000, 2)
    assert farm(recalculated, 'A')['evaluation']['urgency']['known'] == 6
    assert any(item['farmId'] == 'A' and item['code'] == 'assessment_stale' for item in plan['snapshot']['materialMissing'])
    payload = decision_payload(recalculated, acknowledge=True)
    payload['acknowledgeMissing'] = False
    status, missing = http(origin, decision_path(plan), payload, auth=auth)
    assert (status, missing.get('error')) == (422, 'unacknowledged_missing_evidence')
    dialog = review_dialog(page, 2, 'Approuver')
    expect(dialog.get_by_role('checkbox', name=re.compile('information.*manquante', re.I))).to_be_visible()
    submit_decision(page, acknowledge_dialog(dialog, 2))
    expect(dialog).not_to_be_visible()
    assert read_room(origin, auth)['currentPlan']['status'] == 'approved'
    page.close()
    print('PASS: exact 48-hour expiry without revision change, stale confirmation 409 and UI recovery, visible expired evidence and separate missing acknowledgment.')


def time_rehearsal(browser, origin, errors, db, auth):
    node_fixture('dev03-browser-fixture', db, 'reset')
    page = open_manager(browser, origin, errors, auth)
    started = time.monotonic()
    recalculate(page)
    expect(page.get_by_role('button', name='Approuver V1', exact=True)).to_be_visible()
    assert_plan(read_room(origin, auth), 1, ['A', 'B'], 280_000, 2)
    page.get_by_label('Créneaux de visite', exact=True).fill('1')
    recalculate(page)
    expect(page.get_by_text('140 TND restants', exact=False).first).to_be_visible()
    expect(page.get_by_text('0 créneau disponible', exact=False).first).to_be_visible()
    dialog = review_dialog(page, 2, 'Approuver')
    submit_decision(page, acknowledge_dialog(dialog, 2))
    expect(dialog).not_to_be_visible()
    elapsed = time.monotonic() - started
    assert elapsed < 85, elapsed
    assert read_room(origin, auth)['currentPlan']['approvalApplicable']
    page.close()
    print(f'PASS: V1 generation through V2 approval in {elapsed:.2f} s of automated browser interaction (85 s target).')


def verify(origin, output, chrome, db, auth):
    errors = []
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=chrome, headless=True)
        try:
            print(f'Chromium {browser.version} · production · Gemini disabled')
            verify_signature(browser, origin, output, errors, auth)
            verify_evidence(browser, origin, output, errors, db, auth)
            verify_expiry(browser, origin, errors, db, auth)
            time_rehearsal(browser, origin, errors, db, auth)
            assert not errors, errors
        finally:
            browser.close()


def run(options):
    output = Path(options.evidence).resolve()
    output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='ghayth-dev03-browser-') as temporary:
        scratch = Path(temporary).resolve()
        db = scratch / 'browser.sqlite'
        with socket.socket() as reserve:
            reserve.bind(('127.0.0.1', 0))
            port = reserve.getsockname()[1]
        origin = f'http://127.0.0.1:{port}'
        auth = BrowserAuth()
        locked_env = dict(os.environ, GHAYTH_DB_PATH=str(db), GEMINI_API_KEY='', NEXT_TELEMETRY_DISABLED='1',
                          **auth.environment())
        # The manager never needs a provider. A call from the test server is an error.
        deny_fetch = '--import=data:text/javascript,globalThis.fetch%3D%28%29%3D%3E%7Bthrow%20new%20Error%28%22Offline%20browser%20verification%22%29%7D'
        locked_env['NODE_OPTIONS'] = ' '.join(filter(None, [locked_env.get('NODE_OPTIONS'), deny_fetch]))
        with (scratch / 'server.log').open('w+', encoding='utf-8') as log:
            process = subprocess.Popen(['node', 'node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1',
                                        '--port', str(port)], cwd=ROOT, env=locked_env, stdout=log, stderr=subprocess.STDOUT)
            try:
                deadline = time.monotonic() + 20
                while True:
                    try:
                        with urlopen(origin + '/login', timeout=2) as response:
                            assert response.status == 200
                            break
                    except OSError:
                        if process.poll() is not None or time.monotonic() > deadline:
                            raise RuntimeError('Production server did not start.') from None
                        time.sleep(0.15)
                verify(origin, output, options.chrome, db, auth)
            except Exception:
                log.seek(0)
                print(log.read())
                raise
            finally:
                process.terminate()
                process.wait(timeout=10)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--evidence', default='docs/dev03')
    parser.add_argument('--chrome', default=os.environ.get('CHROME_PATH', r'C:\Program Files\Google\Chrome\Application\chrome.exe'))
    run(parser.parse_args())
