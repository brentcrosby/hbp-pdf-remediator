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


def fixtures():
    return [subprocess.check_output([
        'node', '--input-type=module', '-e',
        "import {fixture} from './test/fixtures.js'; process.stdout.write(await fixture(process.argv[1]))",
        kind
    ], cwd=ROOT) for kind in ('lump', 'line')]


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

    def download(selector):
        with page.expect_download() as saved:
            page.locator(selector).click()
        return saved.value.path().read_bytes()

    def run(mode, limited=False):
        page.locator(f'input[value="{mode}"]').check()
        page.locator('#process').click()
        page.locator('#status', has_text='outputs ready').wait_for(timeout=120000)
        assert '2 of 2 outputs ready' in page.locator('#status').inner_text(), page.locator('#queue').inner_text()
        scan(mode)
        pdfs = []
        with zipfile.ZipFile(io.BytesIO(download('#batch'))) as archive:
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
        report_button = '#results .button:not(.primary)'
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

    scan('initial')
    page.locator('[data-open="guide"]').click()
    scan('testing guide')
    page.keyboard.press('Escape')
    load(inputs)
    page.locator('#next-page').click()
    expect(page.locator('#page')).to_contain_text('Page 2')
    page.locator('.file-control').nth(1).click()
    expect(page.locator('#canvas')).to_be_visible(timeout=30000)
    scan('preview')
    if synthetic:
        expect(page.locator('#process')).to_be_disabled()
        load(run('full'))
    page.locator('input[value="repair"]').check()
    page.locator('#options summary').click()
    page.locator('#tables').uncheck()
    for key in ['running', 'numbers', 'decorative', 'order']:
        expect(page.locator('#' + key)).to_be_disabled()
    scan('options')
    run('repair', limited=True)
    page.locator('#tables').check()
    page.locator('#options summary').click()
    run('repair')
    load(run('strip'))
    expect(page.locator('.info').first).to_contain_text('Untagged')
    run('full')
    page.locator('#clear').click()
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
    inputs = [path.read_bytes() for path in args.originals] if args.originals else fixtures()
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
