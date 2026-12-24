"""Optional browser regression checks. From the project root, prepare once with

    npm ci
    npm run build
    python -m pip install playwright
    python -m playwright install chromium

Then run either command locally. Only the second needs external input files.

    python test/browser.py
    python test/browser.py --originals ../lump.pdf ../line.pdf

The first uses generated fixtures. The second takes the published tagged
originals in Lump Sum Backup, Line Item order. Neither represents Adobe output.
Pass --offline ../HBP-Remediator.html for the standalone edition, --browser
webkit for Playwright WebKit, or --executable PATH for an installed browser.
Optional --axe PATH uses a local copy of axe.min.js to check the web interface.
The test serves only dist on a loopback port and rejects nonlocal requests.
There is no sample download and there are no saved PDF or report files.
"""
import argparse
import hashlib
import io
import json
import subprocess
import tempfile
import threading
import zipfile
from contextlib import contextmanager
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parent.parent


class StaticFiles(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


@contextmanager
def site(offline):
    if offline:
        yield offline.resolve(strict=True).as_uri()
        return
    dist = ROOT / 'dist'
    if not (dist / 'index.html').is_file():
        raise FileNotFoundError('Run npm run build first.')
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(StaticFiles, directory=str(dist))) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f'http://127.0.0.1:{server.server_port}/'
        finally:
            server.shutdown()
            thread.join()


def fixture(kind):
    return subprocess.check_output([
        'node', '--input-type=module', '-e',
        "import {fixture} from './test/fixtures.js'; process.stdout.write(await fixture(process.argv[1]))",
        kind
    ], cwd=ROOT)


def check(page, inputs, synthetic, axe):
    page.set_default_timeout(30000)

    def scan(state):
        if axe:
            found = page.evaluate("""async () => (await axe.run()).violations.map(
                v => [v.id, v.nodes.map(n => [n.target, n.failureSummary])])""")
            assert not found, (state, found)

    def load(pdfs):
        if page.locator('#clear').is_visible():
            page.locator('#clear').click()
        page.locator('#files').set_input_files([
            {'name': f'local-test-{i}.pdf', 'mimeType': 'application/pdf', 'buffer': data}
            for i, data in enumerate(pdfs)
        ])
        expect(page.locator('.info').nth(0)).to_contain_text('Lump Sum Backup', timeout=30000)
        expect(page.locator('.info').nth(1)).to_contain_text('Line Item', timeout=30000)
        expect(page.locator('#canvas')).to_be_visible(timeout=30000)
        # An initialized canvas can still be blank if the local JBIG2 decoder is missing.
        assert page.locator('#canvas').evaluate('''canvas => {
          const pixels = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data
          for (let i = 0; i < pixels.length; i += 4) {
            if (pixels[i + 3] > 128 && pixels[i] < 128) return true
          }
          return false
        }''')

    def download(selector, expected_name=None):
        with page.expect_download() as saved:
            page.locator(selector).click()
        if expected_name:
            assert saved.value.suggested_filename == expected_name
        return saved.value.path().read_bytes()

    def mixed_folder(tagged):
        page.locator('#clear').click()
        page.locator('input[value="repair"]').check()
        page.locator('#template').select_option('item')
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / 'private-folder'
            nested = root / 'private-subfolder'
            nested.mkdir(parents=True)
            (root / 'same.pdf').write_bytes(inputs[0])
            (nested / 'same.pdf').write_bytes(fixture('item'))
            (nested / 'moneterelineitem-20261102.PDF').write_bytes(tagged[1])
            (nested / 'ignored.txt').write_text('non-PDF')
            with page.expect_file_chooser() as pick:
                page.locator('#browse-folder').click()
            pick.value.set_files(str(root))
            expect(page.locator('#count')).to_have_text('3')
            expect(page.locator('#notice')).to_contain_text('Skipped 1 non-PDF')
            expect(page.locator('#process')).to_be_enabled()
            expect(page.locator('#process')).to_have_text('Process 1 PDF')
            expect(page.locator('#queue')).to_contain_text('Lump Sum Item')
            for label in ('private-folder', 'private-subfolder', 'ignored.txt'):
                expect(page.locator('#queue')).not_to_contain_text(label)
            page.locator('input[value="auto"]').check()
            expect(page.locator('#template')).to_have_value('auto')
            expect(page.locator('#template')).to_be_disabled()
            expect(page.locator('#process')).to_have_text('Process 3 PDFs')
            expect(page.locator('.file-state', has_text='Full auto-tagging')).to_have_count(2)
            expect(page.locator('.file-state', has_text='Repair existing tags')).to_have_count(1)
            page.locator('.file-control', has_text='Line Item').click()
            page.locator('#title-date').fill('20260230')
            expect(page.locator('#share-title')).to_be_disabled()
            page.locator('#title-date').fill('20261102')
            page.locator('#share-title').click()
            expect(page.locator('#share-status')).to_contain_text('Updated 3 titles')
            for kind in ('Lump Sum Backup', 'Lump Sum Item', 'Line Item'):
                page.locator('.file-control', has_text=kind).click()
                expect(page.locator('#pdf-title')).to_have_value('Monterey ' + kind + ' 20261102')
                page.locator('#reset-title').click()
            page.locator('#strict-totals').check()
            custom = 'Area 7 & North – Test'
            page.locator('.file-control', has_text='Lump Sum Item').click()
            page.locator('#pdf-title').fill(custom)
            expect(page.locator('#title-summaries')).to_be_checked()
            page.locator('.file-control', has_text='Line Item').click()
            expect(page.locator('#pdf-title')).to_have_value('Monterey Line Item 20261102')
            page.locator('#title-city').fill('Monterey Bay')
            page.locator('#title-type').fill('Line Items')
            page.locator('#title-date').fill('20261103')
            expect(page.locator('#pdf-title')).to_have_value('Monterey Bay Line Items 20261103')
            page.locator('#reset-title').click()
            expect(page.locator('#pdf-title')).to_have_value('Monterey Line Item 20261102')
            page.locator('#title-city').fill('Monterey Bay')
            page.locator('#title-summaries').uncheck()
            page.locator('.file-control', has_text='Lump Sum Item').click()
            expect(page.locator('#pdf-title')).to_have_value(custom)
            expect(page.locator('#title-summaries')).to_be_checked()
            scan('folder and mixed modes')
            page.locator('#process').click()
            expect(page.locator('#status')).to_contain_text('3 of 3 outputs ready', timeout=120000)
            with zipfile.ZipFile(io.BytesIO(download('#batch'))) as archive:
                names = archive.namelist()
                assert len(names) == len(set(names)) == 6
                assert not any('\\' in n or 'private-' in n for n in names)
                assert sorted(Path(n).name for n in names if n.lower().endswith('.pdf')) == ['moneterelineitem-20261102.PDF','same.pdf','same.pdf']
                routes = {}
                for name in names:
                    if not name.lower().endswith('.pdf'):
                        continue
                    report = json.loads(archive.read(name[:-4] + '-report.json'))
                    assert report['sha256'] == hashlib.sha256(archive.read(name)).hexdigest()
                    assert report['tables'] == 1 and report['h1'] == 1
                    assert report['options']['customTitle'] == {'item':custom,'line':'Monterey Bay Line Item 20261102','lump':''}[report['format']]
                    assert report['options']['summaryTitle'] == (custom if report['format']=='item' else '')
                    assert report['options']['totalsPolicy'] == 'block'
                    routes[report['format']] = report['mode']
                assert routes == {'lump': 'full', 'line': 'repair', 'item': 'full'}
            page.locator('#strict-totals').uncheck()
            expect(page.locator('#ua-hint')).to_contain_text('Process again')
            page.locator('#title-name').check()
            with zipfile.ZipFile(io.BytesIO(download('#batch'))) as archive:
                assert set(n for n in archive.namelist() if n.endswith('.pdf')) == {
                    'same.pdf', custom + '.pdf', 'Monterey Bay Line Item 20261102.pdf'}
            page.locator('#title-name').uncheck()
            page.locator('#pdf-title').fill('Revised title')
            expect(page.locator('#batch')).to_be_disabled()
            page.locator('#pdf-title').fill(custom)
            expect(page.locator('#batch')).to_be_enabled()
            # Add a second folder. A failed inspection and both untagged
            # inputs must stay out of the next Repair-only ZIP.
            extra = Path(tmp) / 'other'
            extra.mkdir()
            (extra / 'invalid.pdf').write_bytes(b'broken')
            with page.expect_file_chooser() as pick:
                page.locator('#add-folder').click()
            pick.value.set_files(str(extra))
            expect(page.locator('#count')).to_have_text('4')
            expect(page.locator('#results')).to_contain_text('No output created')
            expect(page.locator('#diagnostic-text')).to_contain_text('Failure category')
            assert 'invalid.pdf' not in page.locator('#diagnostic-text').text_content()
            page.locator('input[value="repair"]').check()
            expect(page.locator('#template')).to_have_value('item')
            page.locator('#template').select_option('auto')
            page.locator('#process').click()
            expect(page.locator('#status')).to_contain_text('1 of 1 outputs ready. 3 skipped.')
            with zipfile.ZipFile(io.BytesIO(download('#batch'))) as archive:
                assert len(archive.namelist()) == 2
                assert 'moneterelineitem-20261102.PDF' in archive.namelist()
            page.locator('#clear').click()
        print('Verified mixed 3-format folder, automatic routing, safe ZIP and skipped files')

    def run(mode, limited=False):
        page.locator(f'input[value="{mode}"]').check()
        page.locator('#process').click()
        page.locator('#status', has_text='outputs ready').wait_for(timeout=120000)
        assert '2 of 2 outputs ready' in page.locator('#status').inner_text(), page.locator('#queue').inner_text()
        if not synthetic and mode != 'strip' and not limited:
            expect(page.locator('#glyph')).to_be_hidden()
        scan(mode)
        page.locator('#zip-reports').uncheck()
        expect(page.locator('#zip-name')).to_have_value('complete')
        with zipfile.ZipFile(io.BytesIO(download('#batch', 'complete.zip'))) as archive:
            assert len(archive.namelist()) == 2
            assert all(n.endswith('.pdf') for n in archive.namelist())
        page.locator('#zip-reports').check()
        pdfs = []
        page.locator('#zip-name').fill('Monterey 20261102.ZIP')
        with zipfile.ZipFile(io.BytesIO(download('#batch', 'Monterey 20261102.zip'))) as archive:
            page.locator('#zip-name').fill('complete')
            files = sorted(n for n in archive.namelist() if n.endswith('.pdf'))
            assert len(files) == 2 and len(archive.namelist()) == 4
            for index, name in enumerate(files):
                pdf = archive.read(name)
                report = json.loads(archive.read(name[:-4] + '-report.json'))
                assert pdf.startswith(b'%PDF-')
                assert report['format'] == ('lump', 'line')[index]
                assert report['mode'] == mode and report['pages'] == (2 if synthetic else (32, 8)[index])
                assert report['sha256'] == hashlib.sha256(pdf).hexdigest()
                assert report['pac3Executed'] is False and 'pac3Review' not in report
                assert report['preflightBefore']['checks'] and report['preflight']['checks']
                assert report['preflight']['pac3Executed'] is False
                assert report['preflight']['tags'] == report['outputTags']
                ua = report['pdfUa1']
                # The public Lump Sum sample is eligible. The public Line Item
                # PDF has a missing glyph, and the synthetic fonts are unembedded.
                expected_id = not synthetic and not limited and mode != 'strip' and index == 0
                assert ua['identified'] == expected_id
                assert pdf.count(b'<pdfuaid:part>1</pdfuaid:part>') == int(expected_id)
                assert (next(c for c in report['preflight']['checks'] if c['id'] == 'ua-id')['status']
                        == ('clear' if expected_id else 'issue'))
                if mode == 'strip':
                    assert report['outputTags'] == 0 and ua['status'] == 'stripped'
                else:
                    assert report['options']['tables'] is (not limited)
                    assert report['h1'] == 1 and report['outputTags'] > 0
                    if limited:
                        assert report['limited'] and report['tables'] == 0
                    else:
                        assert report['tables'] == (1 if synthetic else (147, 9)[index])
                        assert report['links'] == (1 if synthetic else 2)
                        if index == 1 and not synthetic:
                            assert 'notdef-winansi' in ua['blockingChecks'] and 'Page 6' in ua['reason']
                pdfs.append(pdf)
        assert download('#results .primary') in pdfs
        report_button = '#results button:has-text("Report (.json)")'
        active = json.loads(download(report_button))
        assert active['mode'] == mode
        expect(page.locator('#ua-result')).to_have_attribute('data-status', active['pdfUa1']['status'])
        expect(page.locator('#ua-result')).to_contain_text(active['pdfUa1']['reason'])
        expect(page.locator('#pf-comparison')).to_contain_text('Input')
        page.locator('#preflight-details > summary').click()
        checks = active['preflight']['checks']
        for choice in ('all', 'issue', 'manual', 'untested'):
            page.locator('#preflight-filter').select_option(choice)
            expect(page.locator('.pf-check')).to_have_count(
                sum(choice == 'all' or c['status'] == choice for c in checks))
        scan('open preflight')
        if mode == 'full' and synthetic:
            page.locator('#pac-review > summary').click()
            page.locator('#pac-version').fill('test only')
            page.locator('#pac-failures').fill('-1')
            expect(page.locator('#pac-failures')).to_have_attribute('aria-invalid', 'true')
            page.locator('#pac-failures').fill('0')
            page.locator('#pac-warnings').fill('3')
            page.locator('#pac-notes').fill('synthetic UI test')
            scan('manual observations')
            updated = json.loads(download(report_button))
            assert updated['pac3Review'] == dict(source='user-entered', sha256=active['sha256'],
                failures=0, warnings=3, version='test only', notes='synthetic UI test')
            assert updated['preflight'] == active['preflight'] and not updated['pac3Executed']
            with zipfile.ZipFile(io.BytesIO(download('#batch'))) as batch:
                reports = [json.loads(batch.read(n)) for n in batch.namelist() if n.endswith('.json')]
                assert [r for r in reports if 'pac3Review' in r] == [updated]
        print('Verified both reports in', 'limited repair' if limited else mode)
        return pdfs

    expect(page.locator('#strict-totals')).not_to_be_checked()
    expect(page.locator('#zip-reports')).not_to_be_checked()
    expect(page.locator('#auto-glyphs')).to_be_checked()
    page.locator('#auto-glyphs').uncheck()
    scan('initial')
    page.locator('[data-open="guide"]').click()
    scan('testing guide')
    page.keyboard.press('Escape')
    expect(page.locator('#modes input').first).to_have_value('auto')
    expect(page.locator('#modes input').first).to_be_checked()
    load(inputs)
    expect(page.locator('#process')).to_have_text('Process 2 PDFs')
    page.locator('input[value="repair"]').check()
    page.locator('#next-page').click()
    expect(page.locator('#page')).to_contain_text('Page 2')
    page.locator('.file-control').nth(1).click()
    expect(page.locator('#canvas')).to_be_visible(timeout=30000)
    expect(page.locator('#diagnostics > summary')).to_be_visible()
    expect(page.locator('#diagnostic-text')).to_be_hidden()
    scan('preview')
    if synthetic:
        expect(page.locator('#process')).to_be_disabled()
        # A blocked export after inspection should provide useful recovery
        # guidance while leaving both the mode and the options usable.
        page.locator('input[value="full"]').check()
        page.locator('#template').select_option('lump')
        page.locator('#process').click()
        expect(page.locator('#status')).to_contain_text('1 of 2 outputs ready')
        expect(page.locator('#results')).to_contain_text('No output created')
        expect(page.locator('#results .verification')).to_contain_text('Auto-detect')
        expect(page.locator('#diagnostic-text')).to_be_visible()
        technical = page.locator('#diagnostic-text').text_content()
        assert technical.endswith('Failure category · Template')
        assert technical and all(s not in technical for s in (
            'local-test-', 'TEST-8199', 'Example City', 'Test Creek', 'example.org', '1,200', 'template conflicts'))
        # Stub both clipboard outcomes. Tests must leave the user's clipboard alone.
        page.evaluate("""() => Object.defineProperty(navigator, 'clipboard', {
            configurable: true, value: {writeText: async t => { window.testCopied = t }}
        }) && true""")
        page.locator('#copy-diagnostics').click()
        expect(page.locator('#copy-feedback')).to_contain_text('Diagnostics copied')
        assert page.evaluate('window.testCopied') == technical
        page.evaluate("() => { navigator.clipboard.writeText = async () => { throw Error('denied') } }")
        page.locator('#copy-diagnostics').click()
        expect(page.locator('#copy-feedback')).to_contain_text('Ctrl+C')
        assert page.evaluate("() => window.getSelection().toString().trim()") == technical.strip()
        page.evaluate("() => { delete navigator.clipboard; delete window.testCopied }")
        page.locator('.file-control').first.click()
        expect(page.locator('#diagnostic-text')).to_be_hidden()
        expect(page.locator('#copy-feedback')).to_be_empty()
        page.locator('.file-control').nth(1).click()
        expect(page.locator('#diagnostic-text')).to_be_visible()
        scan('blocked export diagnostics')
        page.locator('#template').select_option('auto')
        tagged = run('full')
        mixed_folder(tagged)
        load(tagged)
    page.locator('input[value="repair"]').check()
    page.locator('.file-control').nth(1).click()
    page.locator('#options summary').click()
    expect(page.locator('#tables')).to_be_enabled()
    expect(page.locator('#tables')).to_be_checked()
    expect(page.locator('#tables-full')).to_be_hidden()
    page.locator('#tables').uncheck()
    expect(page.locator('#option-count')).to_contain_text('4 of 9 on')
    expect(page.locator('#option-note')).to_contain_text('Turn on Reconstruct tables')
    for key in ['running', 'numbers', 'decorative', 'order']:
        expect(page.locator('#' + key)).to_be_disabled()
    page.locator('input[value="full"]').check()
    expect(page.locator('#tables')).to_be_hidden()
    expect(page.locator('#tables-full')).to_be_visible()
    expect(page.locator('#tables-full')).to_contain_text('Always on')
    expect(page.locator('#option-count')).to_contain_text('9 of 9 on')
    scan('automatic table reconstruction')
    page.locator('input[value="strip"]').check()
    expect(page.locator('#options')).to_be_hidden()
    expect(page.locator('#strip-message')).to_be_visible()
    page.locator('input[value="repair"]').check()
    expect(page.locator('#tables')).to_be_visible()
    expect(page.locator('#tables')).to_be_enabled()
    expect(page.locator('#tables')).not_to_be_checked()
    scan('options')
    run('repair', limited=True)
    page.locator('#tables').check()
    expect(page.locator('#option-count')).to_contain_text('9 of 9 on')
    page.locator('#options summary').click()
    run('repair')
    if not synthetic:
        page.locator('#results button:has-text("Review glyphs")').click()
        expect(page.locator('#glyph-list')).to_contain_text('Page 6')
        page.locator('#all-glyphs').click()
        page.locator('#delete-glyph').click(timeout=30000)
        expect(page.locator('#glyph')).to_be_hidden(timeout=120000)
        for repeat in (False, True):
            if repeat:
                page.locator('#pdf-title').fill('Line Item revised')
                page.locator('#process').click()
                expect(page.locator('#status')).to_contain_text('2 of 2 outputs ready', timeout=120000)
            expect(page.locator('#ua-result')).to_have_attribute('data-status', 'included')
            expect(page.locator('#glyph')).to_be_hidden()
            revised = json.loads(download('#results button:has-text("Report (.json)")'))
            assert revised['format'] == 'line' and len(revised['deletedGlyphs']) == 1
            assert not any(c['status'] == 'issue' for c in revised['preflight']['checks'])
            assert download('#results .primary').count(b'<pdfuaid:part>1</pdfuaid:part>') == 1
    load(run('strip'))
    expect(page.locator('.info').first).to_contain_text('Untagged')
    run('full')
    page.locator('#clear').click()
    expect(page.locator('#diagnostic-text')).to_be_empty()
    page.locator('#files').set_input_files({'name': 'invalid.pdf', 'mimeType': 'application/pdf', 'buffer': b'broken'})
    expect(page.locator('#results')).to_contain_text('No output created')
    expect(page.locator('#process')).to_be_disabled()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--originals', type=Path, nargs=2, metavar=('LUMP', 'LINE'))
    parser.add_argument('--browser', default='chromium', choices=['chromium', 'webkit', 'firefox'])
    parser.add_argument('--executable')
    parser.add_argument('--offline', type=Path)
    parser.add_argument('--axe', type=Path)
    args = parser.parse_args()
    inputs = [path.read_bytes() for path in args.originals] if args.originals else [fixture(k) for k in ('lump', 'line')]
    errors = []
    with site(args.offline) as url, sync_playwright() as pw:
        browser = getattr(pw, args.browser).launch(executable_path=args.executable)
        context = browser.new_context(accept_downloads=True, service_workers='block')
        allowed = {p.relative_to(ROOT / 'dist').as_posix() for p in (ROOT / 'dist').rglob('*') if p.is_file()}

        def restrict(route):
            req = route.request
            parts = urlsplit(req.url)
            if req.method == 'GET' and (req.url == url or parts.scheme in {'blob', 'data'} or (
                not args.offline and req.url.startswith(url) and not parts.query
                and parts.path.lstrip('/') in allowed
            )):
                route.continue_()
            else:
                errors.append('Unexpected network request')
                route.abort()

        context.route('**/*', restrict)
        page = context.new_page()
        page.on('pageerror', lambda err: errors.append(str(err)))
        page.on('console', lambda msg: errors.append(msg.text) if msg.type == 'error' else None)
        if args.axe:
            page.add_init_script(path=args.axe)
        page.goto(url)
        check(page, inputs, args.originals is None, args.axe)
        assert not errors, errors
        context.close()
        browser.close()
    print('Browser checks passed.')


if __name__ == '__main__':
    main()
