"""DEV02 acceptance against a production build and a disposable SQLite database."""

import argparse
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time
from urllib.request import urlopen

from playwright.sync_api import expect, sync_playwright

sys.dont_write_bytecode = True
from browser_auth import BrowserAuth


ROOT = Path(__file__).resolve().parents[1]
REPORT_OBSERVED = '2026-11-29T08:30'


def run(options):
    output = Path(options.evidence).resolve()
    output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='ghayth-dev02-browser-') as temporary:
        scratch = Path(temporary).resolve()
        assert scratch.is_relative_to(Path(tempfile.gettempdir()).resolve())
        db = scratch / 'browser.sqlite'

        def fixture(command, variant=None):
            args = ['node', 'scripts/dev02-browser-fixture.ts', str(db), command]
            if variant:
                args.append(variant)
            completed = subprocess.run(args, cwd=ROOT, check=True, text=True, encoding='utf-8', capture_output=True)
            return json.loads(completed.stdout)

        before = fixture('seed')
        assert before['plan']['selected'] == ['B'] and before['plan']['approved']
        assert before['plan']['cost'] == 120_000
        assert before['plan']['limits']['budgetMillimes'] == 300_000 and before['plan']['limits']['inspectionSlots'] == 1
        assert {farm['farmId']: farm['known'] for farm in before['farms'] if farm['farmId'] in {'A', 'B'}} == {'A': 6, 'B': 6}
        with socket.socket() as reserve:
            reserve.bind(('127.0.0.1', 0))
            port = reserve.getsockname()[1]
        origin = f'http://127.0.0.1:{port}'
        auth = BrowserAuth()
        locked_env = dict(os.environ, GHAYTH_DB_PATH=str(db), GEMINI_API_KEY='', NEXT_TELEMETRY_DISABLED='1',
                          **auth.environment())
        # Refuse all outbound server fetches during this offline verification.
        deny_fetch = '--import=data:text/javascript,globalThis.fetch%3D%28%29%3D%3E%7Bthrow%20new%20Error%28%22Offline%20browser%20verification%22%29%7D'
        locked_env['NODE_OPTIONS'] = ' '.join(filter(None, [locked_env.get('NODE_OPTIONS'), deny_fetch]))
        with (scratch / 'server.log').open('w+', encoding='utf-8') as log:
            process = subprocess.Popen([
                'node', 'node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', str(port),
            ], cwd=ROOT, env=locked_env, stdout=log, stderr=subprocess.STDOUT)
            try:
                deadline = time.monotonic() + 20
                while True:
                    try:
                        with urlopen(origin + '/login', timeout=2) as response:
                            assert response.status == 200
                            break
                    except OSError:
                        if process.poll() is not None or time.monotonic() > deadline:
                            log.seek(0)
                            raise RuntimeError(log.read())
                        time.sleep(0.15)
                try:
                    verify(origin, output, options.chrome, fixture, before, auth)
                except Exception:
                    log.seek(0)
                    print(log.read())
                    raise
            finally:
                process.terminate()
                process.wait(timeout=10)


def verify(origin, output, chrome, fixture, before, auth):
    offline_drafts = {}
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=chrome, headless=True)
        page = browser.new_page(viewport={'width': 360, 'height': 800}, device_scale_factor=1,
                                timezone_id='America/Los_Angeles')
        auth.login(page, origin, 'AGRICULTEUR')
        page.set_default_timeout(7000)
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        client_responses = []
        page.on('response', lambda response: client_responses.append(response) if response.url.startswith(origin) else None)

        def handle_analysis(route):
            request = route.request.post_data_json or {}
            draft = offline_drafts.get((request.get('farmId'), request.get('text')))
            if draft and 'mode' not in request:
                assert draft['origin'] == 'structured_fixture' and draft['provider'] is None
                route.fulfill(status=200, json=draft)
            else:
                route.continue_()

        page.route('**/api/reports/analyze', handle_analysis)
        page.goto(origin + '/signalement')
        page.get_by_role('heading', name='Signaler une observation').wait_for()

        def state(name):
            page.get_by_role('heading', name=name, exact=True).wait_for()
            assert page.evaluate('document.documentElement.scrollWidth === innerWidth'), name

        def shot(name):
            page.evaluate('window.scrollTo(0, 0)')
            page.screenshot(path=str(output / name), full_page=True, animations='disabled')

        def entry(farm, text):
            page.get_by_label('Exploitation', exact=True).select_option(farm)
            editor = page.get_by_label('Votre observation', exact=True)
            editor.fill(text)
            return editor

        def submit():
            with page.expect_response(lambda r: r.url.endswith('/api/reports') and r.request.method == 'POST') as response:
                page.get_by_role('button', name='Confirmer et envoyer', exact=True).click()
            assert response.value.status == 200, response.value.text()
            state('Signalement transmis')
            return response.value.request.post_data_json, response.value.json()

        def restart():
            page.get_by_role('button', name='Faire un autre signalement').click()
            state('Signaler une observation')

        analysis = page.get_by_role('button', name='Analyser mon observation')
        assert analysis.is_disabled()
        page.keyboard.press('Tab')
        assert page.evaluate('document.activeElement.tagName') == 'SELECT'
        assert page.evaluate('getComputedStyle(document.activeElement).outlineWidth') == '2px'
        shot('07-mobile-360.png')

        fresh = fixture('draft', 'fresh')
        offline_drafts[('A', fresh['text'])] = fresh['response']
        assert fixture('state') == before, 'creating a draft must not change the planning state'
        editor = entry('A', fresh['text'])
        assert editor.evaluate('(el) => getComputedStyle(el).direction') == 'ltr'
        assert analysis.bounding_box()['height'] >= 44
        shot('01-saisie-360.png')
        editor.fill('السقي مقصوص في زوز صفوف بحذا البير.')
        assert editor.evaluate('(el) => getComputedStyle(el).direction') == 'rtl'
        shot('02-arabe-tunisien-360.png')
        editor.fill(fresh['text'])
        analysis.click()
        state('Vérifier le signalement')
        assert page.get_by_text('Données de test structurées', exact=True).is_visible()
        assert page.locator('blockquote').inner_text() == fresh['text']
        assert page.locator('bdi[dir=auto]').count() == 1
        assert fixture('state') == before
        assert page.get_by_role('button', name='Confirmer et envoyer').is_disabled()
        shot('03-revue-fixture-360.png')
        page.get_by_label('Date et heure d’observation').fill(REPORT_OBSERVED)
        page.get_by_label('État du signalement').select_option('confirmed_signals')
        payload, confirmation = submit()
        assert confirmation['receipt']['observedAt'] == 1795937400000  # 07:30 UTC, 08:30 Tunis.
        assert confirmation['receipt']['farmId'] == 'A' and confirmation['receipt']['facts'][0]['provenance'] == 'accepted'
        assert fixture('state')['plan']['status'] == 'stale'
        replanned = fixture('replan', 'fresh')
        assert replanned['plan']['selected'] == ['A'] and replanned['plan']['cost'] == 160_000
        assert next(farm for farm in replanned['farms'] if farm['farmId'] == 'A')['known'] == 10
        api = page.request
        headers = {'Origin': origin, 'Content-Type': 'application/json'}
        same = api.post(origin + '/api/reports', data=payload, headers=headers)
        assert same.status == 200 and same.json() == confirmation
        conflict = api.post(origin + '/api/reports', data={**payload, 'observedAt': None}, headers=headers)
        assert conflict.status == 409
        foreign = api.post(origin + '/api/reports', data=payload, headers={**headers, 'Origin': 'https://elsewhere.invalid'})
        assert foreign.status == 403
        shot('05-confirmation-360.png')

        restart()
        correction = fixture('draft', 'correction')
        offline_drafts[('A', correction['text'])] = correction['response']
        entry('A', correction['text'])
        analysis.click()
        state('Vérifier le signalement')
        assert page.locator('blockquote').evaluate('(el) => getComputedStyle(el).direction') == 'rtl'
        page.get_by_role('button', name='Modifier Coupure d’irrigation').click()
        page.get_by_label('État du signal', exact=True).select_option('absent')
        expect(page.get_by_text('Absent · Modifié · Explicite', exact=True)).to_be_visible()
        shot('04-correction-360.png')
        page.get_by_label('Date et heure d’observation').fill(REPORT_OBSERVED)
        page.get_by_label('État du signalement').select_option('explicit_no_signal')
        _, corrected = submit()
        assert corrected['receipt']['facts'][0]['provenance'] == 'edited'
        fallback_plan = fixture('replan', 'correction')
        corrected_farm = next(farm for farm in fallback_plan['farms'] if farm['farmId'] == 'A')
        assert fallback_plan['plan']['selected'] == ['B'] and corrected_farm['field'] == 0

        restart()
        mixed = 'الماء تقصّ اليوم · Oliveraie C <img src=x onerror="window.__xss=1">'
        editor = entry('C', mixed)
        assert editor.evaluate('(el) => getComputedStyle(el).direction') == 'rtl'
        with page.expect_response(lambda r: r.url.endswith('/api/reports/analyze')) as request:
            analysis.click()
        assert request.value.status == 200
        failure = request.value.json()
        assert failure['origin'] == 'manual' and failure['errorCode'] == 'missing_gemini_api_key', failure
        state('Analyse indisponible')
        assert page.locator('blockquote').inner_text() == mixed
        assert page.get_by_role('button', name='Analyse IA enregistrée').count() == 0
        shot('06-reprise-360.png')
        page.get_by_role('button', name='Réessayer', exact=True).click()
        state('Analyse indisponible')
        page.get_by_role('button', name='Saisie manuelle', exact=True).click()
        state('Vérifier le signalement')
        assert page.locator('blockquote').inner_text() == mixed
        assert page.locator('blockquote img').count() == 0
        assert page.evaluate('window.__xss === undefined')
        page.get_by_role('button', name='Ajouter un signal').click()
        page.get_by_label('Signal relevé', exact=True).select_option('dry_soil')
        page.get_by_role('button', name='Retirer', exact=True).click()
        expect(page.get_by_text('Aucun signal dans la liste.', exact=False)).to_be_visible()
        page.get_by_role('button', name='Ajouter un signal').click()
        page.get_by_label('Signal relevé', exact=True).select_option('dry_soil')
        page.get_by_label('État du signal', exact=True).select_option('unclear')
        page.get_by_label('Je ne connais pas la date').check()
        assert page.get_by_label('Date et heure d’observation').is_disabled()
        page.get_by_label('État du signalement').select_option('unresolved')
        _, manual = submit()
        assert manual['receipt']['observedAt'] is None and manual['receipt']['facts'][0]['provenance'] == 'added'
        stored = next(farm for farm in fixture('state')['farms'] if farm['farmId'] == 'C')
        assert stored['assessment']['draftOrigin'] == 'manual' and stored['assessment']['text'] == mixed and stored['field'] is None

        manager = browser.new_page()
        auth.login(manager, origin, 'RESPONSABLE')
        assert manager.request.get(origin + '/decision-room', max_redirects=0).status == 200
        manager.close()
        assert api.get(origin + '/ghayth/ghayth-lockup-light.svg').status == 200
        assert not errors, errors
        delivered = [response.text() for response in client_responses if 'javascript' in response.headers.get('content-type', '')]
        assert not any('GEMINI_API_KEY' in source or 'generativelanguage.googleapis.com' in source for source in delivered)
        print(f'Chromium {browser.version} · 360px · developer fixtures explicitly labeled')
        print('PASS: keyboard focus, French/RTL/mixed rendering, draft isolation, real HTTP submission, A 6→10 and B→A.')
        print('PASS: absent correction, unknown time, original text, replay 200, mismatched replay 409, cross-origin 403.')
        print('PASS: typed provider failure, retry, manual recovery, escaped markup, browser bundle audit, 7 screenshots.')
        browser.close()


if __name__ == '__main__':
    command = argparse.ArgumentParser(description=__doc__)
    command.add_argument('--evidence', default='docs/dev02')
    command.add_argument('--chrome', default=os.environ.get('CHROME_PATH', r'C:\Program Files\Google\Chrome\Application\chrome.exe'))
    run(command.parse_args())
