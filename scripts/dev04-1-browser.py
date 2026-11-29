"""Production acceptance of the GHAYTH local accounts and fictional priority map."""

import argparse
from importlib import import_module
import os
import re
import sys

from playwright.sync_api import expect, sync_playwright

sys.dont_write_bytecode = True
dev04 = import_module('dev04-browser')
dev03 = dev04.dev03

MANAGER_APIS = (
    ('GET', '/api/decision-room'),
    ('POST', '/api/decision-room/plans'),
    ('PATCH', '/api/decision-room/farms/D/access'),
    ('POST', '/api/decision-room/plans/placeholder/decision'),
)
FARMER_APIS = (('POST', '/api/reports/analyze'), ('POST', '/api/reports'))
OUTCOMES = {'selected': 'Retenue', 'deferred': 'Différée', 'ineligible': 'Hors plan',
            'review': 'Hors plan', 'no_signal': 'Hors plan'}
ELIGIBILITY = {'eligible': 'Admissible', 'ineligible': 'Non admissible',
               'review': 'À vérifier', 'no_signal': 'Aucun signal de visite'}
FRESHNESS = {'fresh': 'Récente', 'stale': 'Expirée', 'missing': 'Absente',
             'missing_time': 'Date inconnue'}


def check_protection(page, origin, endpoints, status, error):
    for method, path in endpoints:
        options = {'headers': {'Origin': origin}, 'method': method}
        if method != 'GET':
            options['data'] = {}
        response = page.request.fetch(origin + path, **options)
        assert response.status == status, (method, path, response.status)
        assert response.json()['error'] == error, (method, path)


def sign_in(page, origin, username, password, status):
    page.get_by_label('Identifiant', exact=True).fill(username)
    page.get_by_label('Mot de passe', exact=True).fill(password)
    with page.expect_response(lambda response: response.url == origin + '/api/auth/login'
                              and response.request.method == 'POST') as login:
        page.get_by_role('button', name='Se connecter', exact=True).click()
    assert login.value.status == status, f'login returned HTTP {login.value.status}'


def authenticate(manager, farmer, origin, output, auth):
    for path in ('/', '/signalement', '/decision-room'):
        manager.goto(origin + path)
        expect(manager).to_have_url(origin + '/login')
    check_protection(manager, origin, (*MANAGER_APIS, *FARMER_APIS), 401, 'authentication_required')
    dev03.screenshot(manager, output, '01-connexion.png')

    manager_credentials = auth.credentials('RESPONSABLE')
    sign_in(manager, origin, manager_credentials['username'], manager_credentials['password'] + '-invalid', 401)
    expect(manager.get_by_text('Identifiant ou mot de passe incorrect.', exact=True)).to_be_visible()
    sign_in(manager, origin, **manager_credentials, status=200)
    expect(manager).to_have_url(origin + '/decision-room')
    manager.goto(origin + '/signalement')
    expect(manager).to_have_url(origin + '/decision-room')
    check_protection(manager, origin, FARMER_APIS, 403, 'forbidden_role')

    cookie = next(item for item in manager.context.cookies(origin) if item['name'] == 'ghayth_session')
    assert cookie['httpOnly'] and cookie['sameSite'] == 'Strict' and cookie['path'] == '/'
    assert not cookie['secure'] and cookie['expires'] > 0
    assert 'ghayth_session=' not in manager.evaluate('document.cookie')
    manager.get_by_role('button', name='Se déconnecter', exact=True).click()
    expect(manager).to_have_url(origin + '/login')
    replay = manager.request.get(origin + '/api/decision-room', headers={
        'Origin': origin, 'Cookie': f"{cookie['name']}={cookie['value']}",
    })
    assert replay.status == 401 and replay.json()['error'] == 'authentication_required'
    manager.goto(origin + '/decision-room')
    expect(manager).to_have_url(origin + '/login')
    sign_in(manager, origin, **manager_credentials, status=200)
    expect(manager).to_have_url(origin + '/decision-room')

    farmer.goto(origin + '/login')
    sign_in(farmer, origin, **auth.credentials('AGRICULTEUR'), status=200)
    expect(farmer).to_have_url(origin + '/signalement')
    farmer.goto(origin + '/decision-room')
    expect(farmer).to_have_url(origin + '/signalement')
    check_protection(farmer, origin, MANAGER_APIS, 403, 'forbidden_role')
    assert farmer.evaluate('document.documentElement.scrollWidth === innerWidth')
    expect(farmer.get_by_role('heading', name='Signaler une observation', exact=True)).to_be_visible()
    dev03.screenshot(farmer, output, '02-signalement.png')
    print('PASS: role redirects, invalid login, both API boundaries, HttpOnly cookie, and revoked-cookie replay.')


def show_map(page):
    toggle = page.get_by_role('button', name='Cartographie des priorités', exact=True)
    if toggle.get_attribute('aria-pressed') != 'true':
        toggle.click()
    expect(toggle).to_have_attribute('aria-pressed', 'true')
    expect(page.get_by_test_id('priority-map')).to_be_visible()
    return toggle


def verify_map(page, room):
    panel = page.get_by_test_id('priority-map')
    assert panel.get_by_test_id(re.compile(r'^priority-marker-[ABCD]$')).count() == 4
    expect(panel.get_by_text(re.compile('Positions fictives'))).to_be_visible()
    expect(panel.get_by_role('list', name='Légende des priorités')).to_be_visible()
    current = room['currentPlan']
    rows = {item['farmId']: item for item in current['snapshot']['rows']} if current else {}
    for farm_id in 'ABCD':
        evaluation = dev03.farm(room, farm_id)['evaluation']
        urgency = evaluation['urgency']
        marker = panel.get_by_test_id(f'priority-marker-{farm_id}')
        expect(marker).to_have_attribute('data-urgency', urgency['level'])
        known, upper = urgency['known'], urgency['upper']
        severity = urgency['level']
        tone = 'unknown' if known < upper and severity != 'high' else severity
        expect(marker).to_have_attribute('data-tone', 'lower' if tone == 'none' else tone)
        score = f'{known} / 10' if known == upper else f'{known}–{upper} / 10'
        expect(panel.get_by_test_id(f'priority-score-{farm_id}')).to_have_text(score)
        expect(panel.get_by_test_id(f'priority-eligibility-{farm_id}')).to_have_text(ELIGIBILITY[evaluation['eligibility']])
        outcome = OUTCOMES[rows[farm_id]['outcome']] if farm_id in rows else 'En attente'
        expect(panel.get_by_test_id(f'priority-outcome-{farm_id}')).to_have_text(outcome)
        expect(panel.get_by_test_id(f'priority-cost-{farm_id}')).to_have_text(f"{evaluation['costMillimes'] // 1000} TND")
        freshness = FRESHNESS.get(evaluation['evidence']['assessmentStatus'])
        if freshness:
            expect(panel.get_by_test_id(f'priority-freshness-{farm_id}')).to_contain_text(freshness)


def verify_signature(manager, origin, output, auth):
    toggle = manager.get_by_role('button', name='Cartographie des priorités', exact=True)
    expect(toggle).to_have_attribute('aria-pressed', 'false')
    show_map(manager)
    empty = dev03.read_room(origin, auth)
    assert empty['currentPlan'] is None
    verify_map(manager, empty)
    dev03.screenshot(manager, output, '03-decision-room-carte.png')
    toggle.click()
    dev03.recalculate(manager)
    expect(manager.get_by_role('button', name='Approuver V1', exact=True)).to_be_visible()
    dev04.verify_projection(manager, 1, 300, 2, 280, 20, 'Retenue')
    manager.set_viewport_size({'width': 1600, 'height': 1000})
    show_map(manager)
    v1 = dev03.read_room(origin, auth)
    dev03.assert_plan(v1, 1, ['A', 'B'], 280_000, 2)
    verify_map(manager, v1)
    expect(manager.get_by_test_id('priority-escalation-D')).to_be_visible()
    expect(manager.locator('[data-farm-id="D"]')).to_be_visible()
    dev03.screenshot(manager, output, '05-carte-v1.png')

    manager.get_by_test_id('priority-marker-D').focus()
    manager.keyboard.press('Enter')
    evidence = manager.locator('#dr-farm-D')
    expect(evidence).to_be_focused()
    expect(evidence.get_by_label('État de l’accès', exact=True)).to_have_value('unconfirmed')
    expect(manager.get_by_test_id('priority-map')).to_be_visible()
    dev03.screenshot(manager, output, '04-preuves-oliveraie-d.png')
    manager.locator('[data-farm-id="D"]').get_by_role('button', name=re.compile('Voir les preuves')).click()

    manager.get_by_label('Créneaux de visite', exact=True).fill('1')
    dev03.recalculate(manager)
    expect(manager.get_by_text('140 TND restants', exact=True)).to_be_visible()
    expect(manager.get_by_text('0 créneau disponible', exact=True)).to_be_visible()
    v2 = dev03.read_room(origin, auth)
    dev03.assert_plan(v2, 2, ['A'], 160_000, 1)
    verify_map(manager, v2)
    for farm_id in 'ABCD':
        assert dev03.farm(v1, farm_id)['evaluation']['urgency'] == dev03.farm(v2, farm_id)['evaluation']['urgency']
    expect(manager.get_by_test_id('priority-escalation-D')).to_be_visible()
    expect(manager.get_by_test_id('priority-outcome-B')).to_have_text('Différée')
    expect(manager.get_by_test_id('priority-eligibility-B')).to_have_text('Admissible')
    dev03.screenshot(manager, output, '06-carte-v2.png')

    manager.set_viewport_size({'width': 360, 'height': 800})
    expect(manager.get_by_test_id('priority-map')).to_be_visible()
    assert manager.evaluate('document.documentElement.scrollWidth === innerWidth')
    manager.get_by_test_id('priority-marker-D').focus()
    manager.keyboard.press('Enter')
    expect(evidence).to_be_focused()
    expect(manager.get_by_test_id('priority-map')).not_to_be_visible()
    manager.locator('[data-farm-id="D"]').get_by_role('button', name=re.compile('Voir les preuves')).click()
    dev04.verify_projection(manager, 2, 300, 1, 160, 140, 'Différée')
    manager.set_viewport_size({'width': 1600, 'height': 1000})
    print('PASS: four local map pins, keyboard evidence access, responsive views, V1/V2 outcomes and stable urgency.')


def verify_updated_priority(manager, farmer, origin, output, db, auth):
    dev03.node_fixture('dev03-browser-fixture', db, 'reset')
    dev03.node_fixture('dev03-browser-fixture', db, 'seed-evidence-edge-cases')
    dev03.refresh(manager)
    show_map(manager)
    uncertain = dev03.read_room(origin, auth)
    verify_map(manager, uncertain)
    assert dev03.farm(uncertain, 'C')['evaluation']['urgency']['upper'] > dev03.farm(uncertain, 'C')['evaluation']['urgency']['known']
    expect(manager.get_by_test_id('priority-marker-C')).to_have_attribute('data-tone', 'unknown')
    expect(manager.get_by_test_id('priority-freshness-C')).to_contain_text('Date inconnue')

    dev03.node_fixture('dev03-browser-fixture', db, 'reset')
    dev03.node_fixture('dev02-browser-fixture', db, 'seed')
    dev03.refresh(manager)
    show_map(manager)
    before = dev03.read_room(origin, auth)
    old_plan = dev03.assert_plan(before, 1, ['B'], 120_000, 1)
    expect(manager.get_by_test_id('priority-score-A')).to_have_text('6 / 10')
    verify_map(manager, before)

    draft = dev03.node_fixture('dev02-browser-fixture', db, 'draft', 'correction')
    assert draft['response']['origin'] == 'structured_fixture' and draft['response']['provider'] is None

    def fixture_analysis(route):
        assert route.request.post_data_json == {'farmId': 'A', 'text': draft['text']}
        route.fulfill(status=200, json=draft['response'])

    farmer.route('**/api/reports/analyze', fixture_analysis)
    farmer.get_by_label('Exploitation', exact=True).select_option('A')
    farmer.get_by_label('Votre observation', exact=True).fill(draft['text'])
    farmer.get_by_role('button', name='Analyser mon observation', exact=True).click()
    expect(farmer.get_by_text('Données de test structurées', exact=True)).to_be_visible()
    dev03.refresh(manager)
    review = dev03.read_room(origin, auth)
    assert review['currentPlan'] == old_plan and review['round']['revision'] == before['round']['revision']
    expect(manager.get_by_test_id('priority-score-A')).to_have_text('6 / 10')

    farmer.get_by_label('Date et heure d’observation').fill(dev03.OBSERVED)
    farmer.get_by_label('État du signalement').select_option('confirmed_signals')
    with farmer.expect_response(lambda response: response.url == origin + '/api/reports'
                                and response.request.method == 'POST') as submission:
        farmer.get_by_role('button', name='Confirmer et envoyer', exact=True).click()
    assert submission.value.status == 200
    expect(farmer.get_by_role('heading', name='Signalement transmis', exact=True)).to_be_visible()
    dev03.refresh(manager)
    expect(manager.get_by_test_id('plan-status')).to_have_text('Approbation caduque')
    after = dev03.read_room(origin, auth)
    assert dev03.farm(after, 'A')['assessment']['draftOrigin'] == 'structured_fixture'
    verify_map(manager, after)
    expect(manager.get_by_test_id('priority-score-A')).to_have_text('10 / 10')
    dev03.recalculate(manager)
    expect(manager.get_by_test_id('priority-outcome-A')).to_have_text('Retenue')
    expect(manager.get_by_test_id('priority-outcome-B')).to_have_text('Différée')
    final = dev03.read_room(origin, auth)
    dev03.assert_plan(final, 2, ['A'], 160_000, 1)
    verify_map(manager, final)
    dev03.screenshot(manager, output, '07-priorite-mise-a-jour.png')
    print('PASS: neutral uncertainty, draft leaves the map at 6/10, real confirmation raises A to 10/10, stales V1 and moves the slot.')


def verify(origin, output, chrome, db, auth):
    errors, external = [], []
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=chrome, headless=True)
        try:
            print(f'Chromium {browser.version} · production · Gemini disabled')
            _, manager = dev04.new_context(browser, origin, errors, external, viewport={'width': 1600, 'height': 1000})
            _, farmer = dev04.new_context(browser, origin, errors, external, viewport={'width': 360, 'height': 800},
                                          device_scale_factor=2, timezone_id='America/Los_Angeles')
            authenticate(manager, farmer, origin, output, auth)
            verify_signature(manager, origin, output, auth)
            verify_updated_priority(manager, farmer, origin, output, db, auth)
            assert not errors, errors
            assert not external, external
            print('PASS: no off-origin resource requests or uncaught page errors.')
        finally:
            browser.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--evidence', default='docs/dev04-1')
    parser.add_argument('--chrome', default=os.environ.get('CHROME_PATH', r'C:\Program Files\Google\Chrome\Application\chrome.exe'))
    dev03.verify = verify
    dev03.run(parser.parse_args())
