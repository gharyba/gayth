"""Production browser acceptance and presentation captures for DEV04."""

import argparse
from importlib import import_module
import os
import re
import sys

from playwright.sync_api import expect, sync_playwright


# Import the existing standalone suite without leaving Python cache files in the repo.
sys.dont_write_bytecode = True
dev03 = import_module('dev03-browser')
PROJECTION_VIEWPORTS = ((1280, 720), (1920, 1080))


def new_context(browser, origin, errors, external, **options):
    context = browser.new_context(service_workers='block', **options)

    def local_only(route):
        if route.request.url.startswith(origin + '/'):
            route.continue_()
        else:
            external.append(route.request.url)
            route.abort()

    context.route('**/*', local_only)
    page = context.new_page()
    page.set_default_timeout(7000)
    page.on('pageerror', lambda error: errors.append(str(error)))
    return context, page


def verify_projection(page, version, budget, slots, spent, remaining, outcome):
    a = page.locator('[data-farm-id="A"]')
    b = page.locator('[data-farm-id="B"]')
    d = page.locator('[data-farm-id="D"]')
    resources = page.get_by_test_id('resource-summary')
    expect(page.get_by_label('Budget', exact=True)).to_have_value(str(budget))
    expect(page.get_by_label('Créneaux de visite', exact=True)).to_have_value(str(slots))
    expect(page.get_by_test_id('plan-status')).to_have_text('À approuver')
    visible = {
        'available budget': page.get_by_label('Budget', exact=True),
        'visit capacity': page.get_by_label('Créneaux de visite', exact=True),
        'allocated budget': resources.get_by_text(f'{spent} TND', exact=True),
        'remaining budget': resources.get_by_text(f'{remaining} TND restants', exact=True),
        'remaining capacity': resources.get_by_text('0 créneau disponible', exact=True),
        'plan version': page.get_by_text(f'Plan proposé · V{version}', exact=True),
        'approval state': page.get_by_test_id('plan-status'),
        'selected A': a.get_by_text('Retenue', exact=True),
        'farm B': b.get_by_role('heading', name='Oliveraie B', exact=True),
        'outcome B': b.get_by_text(outcome, exact=True),
        'escalation': page.get_by_role('heading', name=re.compile('À traiter par le responsable')),
        'access blocker': d.get_by_text('Accès non confirmé', exact=True).first,
        'decision action': page.get_by_role('button', name=f'Approuver V{version}', exact=True),
    }

    for width, height in PROJECTION_VIEWPORTS:
        page.set_viewport_size({'width': width, 'height': height})
        page.evaluate('window.scrollTo(0, 0)')
        assert page.evaluate('document.documentElement.scrollWidth === innerWidth'), width
        locations = {}
        for label, locator in visible.items():
            expect(locator).to_be_visible()
            box = locator.bounding_box()
            assert box is not None, label
            locations[label] = round(box['y'] + box['height'])
            assert box['x'] >= 0 and box['y'] >= 0 and box['x'] + box['width'] <= width + 0.5, (label, box)
        clipped = {label: bottom for label, bottom in locations.items() if bottom > height}
        assert not clipped, f'V{version} at {width}×{height} requires scrolling: {clipped}'
        assert page.evaluate('window.scrollX === 0 && window.scrollY === 0')
        print(f'PASS: V{version} at {width}×{height}, all signature items at initial scroll, '
              f'lowest at {max(locations.values())} px.')


def manager_captures(page, origin, output, auth):
    auth.login(page, origin, 'RESPONSABLE')
    page.goto(origin + '/')
    assert page.url == origin + '/decision-room', f'Expected root redirect to the Decision Room, got {page.url}'
    expect(page.get_by_role('heading', name='Planifier les visites', exact=True)).to_be_visible()
    expect(page.get_by_role('button', name='Se déconnecter', exact=True)).to_be_visible()
    expect(page.get_by_text('Scénario simulé', exact=True)).to_be_visible()
    expect(page.get_by_text('Météo simulée', exact=True).first).to_be_visible()

    dev03.recalculate(page)
    expect(page.get_by_role('button', name='Approuver V1', exact=True)).to_be_visible()
    v1 = dev03.assert_plan(dev03.read_room(origin, auth), 1, ['A', 'B'], 280_000, 2)
    verify_projection(page, 1, 300, 2, 280, 20, 'Retenue')
    page.set_viewport_size({'width': 1280, 'height': 720})
    page.screenshot(path=str(output / '05-decision-room-v1.png'), animations='disabled')

    dialog = dev03.review_dialog(page, 1, 'Approuver')
    dev03.submit_decision(page, dev03.acknowledge_dialog(dialog, 1))
    expect(dialog).not_to_be_visible()
    page.get_by_label('Créneaux de visite', exact=True).fill('1')
    dev03.recalculate(page)
    expect(page.get_by_role('button', name='Approuver V2', exact=True)).to_be_visible()
    room = dev03.read_room(origin, auth)
    v2 = dev03.assert_plan(room, 2, ['A'], 160_000, 1)
    assert any(row['farmId'] == 'D' and row['kind'] == 'high' for row in v2['snapshot']['escalations'])
    deferred = next(row for row in v2['snapshot']['rows'] if row['farmId'] == 'B')
    assert deferred['eligibility'] == 'eligible' and deferred['outcome'] == 'deferred'
    assert any(reason['code'] == 'slot_limit' for reason in deferred['reasons'])
    verify_projection(page, 2, 300, 1, 160, 140, 'Différée')
    page.set_viewport_size({'width': 1280, 'height': 720})
    page.screenshot(path=str(output / '06-decision-room-v2.png'), animations='disabled')

    page.get_by_role('button', name='Vérifier l’accès', exact=True).click()
    farm_d = page.locator('[data-farm-id="D"]')
    expect(farm_d.get_by_label('État de l’accès', exact=True)).to_have_value('unconfirmed')
    dev03.screenshot(page, output, '07-escalade-oliveraie-d.png')
    farm_d.get_by_role('button', name=re.compile('Voir les preuves')).click()

    dialog = dev03.review_dialog(page, 2, 'Approuver')
    expect(dialog.get_by_role('checkbox', name=re.compile('cas urgent.*oliveraie D', re.I))).to_be_visible()
    dev03.submit_decision(page, dev03.acknowledge_dialog(dialog, 2))
    expect(dialog).not_to_be_visible()
    status = page.get_by_test_id('plan-status')
    expect(status).to_have_text('Approuvé')
    page.evaluate('window.scrollTo(0, 0)')
    expect(status).to_be_in_viewport(ratio=1)
    expect(page.get_by_role('heading', name=re.compile('À traiter par le responsable'))).to_be_in_viewport(ratio=1)
    expect(farm_d.get_by_text('Accès non confirmé', exact=True).first).to_be_in_viewport(ratio=1)
    page.get_by_text('Historique des versions', exact=True).click()
    expect(page.get_by_text('V1 · Approbation caduque', exact=True)).to_be_visible()
    expect(page.get_by_text('V2 · Approuvé', exact=True)).to_be_visible()
    approved = dev03.read_room(origin, auth)
    assert approved['currentPlan']['approvalApplicable']
    assert dev03.farm(approved, 'D')['farm']['access'] == 'unconfirmed'
    old = next(row for row in approved['history'] if row['planId'] == v1['planId'])
    assert old['decision']['decision'] == 'approved' and not old['approvalApplicable']
    dev03.screenshot(page, output, '08-v2-approuve-historique-v1.png')
    print('PASS: V2 approval and unresolved D escalation at initial 1280×720 scroll, with historical V1 preserved.')


def farmer_captures(page, origin, output, db, auth):
    dev03.node_fixture('dev03-browser-fixture', db, 'reset')
    dev03.node_fixture('dev02-browser-fixture', db, 'seed')
    initial = dev03.read_room(origin, auth)
    initial_plan = dev03.assert_plan(initial, 1, ['B'], 120_000, 1)
    assert dev03.farm(initial, 'A')['evaluation']['urgency']['known'] == 6
    fixture = dev03.node_fixture('dev02-browser-fixture', db, 'draft', 'correction')
    assert fixture['response']['origin'] == 'structured_fixture' and fixture['response']['provider'] is None

    def fixture_analysis(route):
        assert route.request.post_data_json == {'farmId': 'A', 'text': fixture['text']}
        route.fulfill(status=200, json=fixture['response'])

    page.route('**/api/reports/analyze', fixture_analysis)
    auth.login(page, origin, 'RESPONSABLE')
    page.goto(origin + '/')
    page.get_by_role('button', name='Se déconnecter', exact=True).click()
    expect(page).to_have_url(origin + '/login')
    auth.login(page, origin, 'AGRICULTEUR')
    page.goto(origin + '/')
    expect(page).to_have_url(origin + '/signalement')
    expect(page.get_by_role('heading', name='Signaler une observation', exact=True)).to_be_visible()
    expect(page.get_by_role('button', name='Changer de rôle', exact=True)).to_be_visible()
    page.get_by_label('Exploitation', exact=True).select_option('A')
    assert page.evaluate('document.documentElement.scrollWidth === innerWidth')
    dev03.screenshot(page, output, '01-signalement.png')

    editor = page.get_by_label('Votre observation', exact=True)
    editor.fill(fixture['text'])
    assert editor.evaluate('(node) => getComputedStyle(node).direction') == 'rtl'
    dev03.screenshot(page, output, '02-observation-arabe-tunisien.png')
    page.get_by_role('button', name='Analyser mon observation', exact=True).click()
    expect(page.get_by_text('Données de test structurées', exact=True)).to_be_visible()
    assert page.locator('blockquote').inner_text() == fixture['text']
    assert dev03.read_room(origin, auth)['currentPlan'] == initial_plan
    dev03.screenshot(page, output, '03-interpretation-donnees-de-test.png')

    page.get_by_label('Date et heure d’observation').fill(dev03.OBSERVED)
    page.get_by_label('État du signalement').select_option('confirmed_signals')
    writes = []
    page.on('request', lambda request: writes.append(request.url)
            if request.method == 'POST' and request.url == origin + '/api/reports' else None)
    with page.expect_response(lambda response: response.url.endswith('/api/reports')
                              and response.request.method == 'POST') as submission:
        page.get_by_role('button', name='Confirmer et envoyer', exact=True).evaluate(
            '(button) => { button.click(); button.click(); }')
    assert submission.value.status == 200, submission.value.text()
    expect(page.get_by_role('heading', name='Signalement transmis', exact=True)).to_be_visible()
    assert len(writes) == 1, writes
    dev03.screenshot(page, output, '04-signalement-confirme.png')

    page.get_by_role('button', name='Changer de rôle', exact=True).click()
    expect(page).to_have_url(origin + '/login')
    auth.login(page, origin, 'RESPONSABLE')
    page.goto(origin + '/')
    expect(page).to_have_url(origin + '/decision-room')
    expect(page.get_by_role('heading', name='Planifier les visites', exact=True)).to_be_visible()
    expect(page.get_by_text('Approbation caduque', exact=True).first).to_be_visible()
    assert page.evaluate('document.documentElement.scrollWidth === innerWidth')
    updated = dev03.read_room(origin, auth)
    assessment = dev03.farm(updated, 'A')['assessment']
    assert assessment['text'] == fixture['text'] and assessment['draftOrigin'] == 'structured_fixture'
    assert dev03.farm(updated, 'A')['evaluation']['urgency']['known'] == 10
    assert updated['round']['revision'] == initial['round']['revision'] + 1
    print('PASS: navigation in both directions at 360 px, RTL input, one real write after duplicate click, '
          'fixture provenance, and stale approval after the 6→10 change.')


def verify(origin, output, chrome, db, auth):
    errors, external = [], []
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=chrome, headless=True)
        print(f'Chromium {browser.version} · production · Gemini disabled')
        desktop, manager = new_context(browser, origin, errors, external, viewport={'width': 1280, 'height': 720})
        manager_captures(manager, origin, output, auth)
        desktop.close()
        mobile, farmer = new_context(browser, origin, errors, external, viewport={'width': 360, 'height': 800},
                                     device_scale_factor=2, timezone_id='America/Los_Angeles')
        farmer_captures(farmer, origin, output, db, auth)
        mobile.close()
        assert not errors, errors
        assert not external, external
        print('PASS: no browser errors or off-origin resource requests.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--evidence', default='docs/dev04')
    parser.add_argument('--chrome', default=os.environ.get('CHROME_PATH', r'C:\Program Files\Google\Chrome\Application\chrome.exe'))
    dev03.verify = verify
    dev03.run(parser.parse_args())
