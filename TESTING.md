# Testing PDF Remediator

**Acrobat Pro and PAC 3 were not run during development.** Use a fresh Acrobat auto-tagged copy for a matched comparison. Existing tags in a published PDF may include manual repairs.

## Prepare matched trials for each template

Choose a supported, tagged PDF that you have permission to test. Keep the original, exports and checker reports outside the repository. Use a separate trial folder for each input.

Repeat these steps for **each** format with automatic template detection and all remediation options enabled. Keep the PDF and JSON change report from each run. The short names below are local aliases for convenience.

| Trial | Input and action | Save separately |
| --- | --- | --- |
| A · Baseline | Run **Strip Tags** on the published original. Reimport the result and check that the app reports it as untagged. Verify with the CLI below. | `baseline.pdf` |
| B · Adobe repair | Auto-tag a copy of A in Acrobat following the instructions below. Run **Repair Existing Tags** on that file. | `adobe.pdf`, `repaired.pdf` |
| C · Full | Take the same untouched A file and run **Full Auto-Tagging**. | `full.pdf` |
| Additional control | Run **Repair Existing Tags** directly on the published original. Keep this result separate from B. | `published-repair.pdf` |

### Prepare genuine Adobe input for B

1. In desktop Acrobat Pro, open Preferences with Ctrl+K on Windows or Command+K on macOS. Under **Accessibility**, disable [cloud-based auto-tagging](https://helpx.adobe.com/acrobat/desktop/make-pdfs-accessible/create-and-check-accessible-pdfs/cloud-auto-tagging-accessibility-pdfs.html). If you cannot confirm local processing, leave B pending.
2. Open a copy of A. Choose **All tools → Prepare for accessibility → Automatically tag PDF**. Save the result locally as `adobe.pdf` before any manual edits, fixes, optimization or additional OCR.
3. Record the Acrobat version and auto-tagging time. Verify the tags panel contains a tree. Save any Add Tags report. Run B in the browser.
4. To reproduce a problem, retain the unedited auto-tagged public sample, its matching baseline, the app report and both checker reports. Include the exact issue, page, table, row and expected behavior. Share only authorized public test materials through a private review channel. Never commit the PDFs.

## Local developer checks

Browser users can skip setup. For developers, run `npm ci` and `npm test` at the repository root. Run `npm run dev` to make the browser exports locally. The independent PDF checks below use Python 3.12 and optionally [veraPDF CLI](https://docs.verapdf.org/cli/validation/) with its explicit PDF/UA-1 profile.

The following shell example assumes one trial folder at `../trial`. Repeat it for each report format. Set `VERA` to your executable or omit both `--vera` and its argument for project checks alone.

```sh
python3 -m venv ../pdf-venv
. ../pdf-venv/bin/activate
python -m pip install -r test/requirements.txt
VERA=/path/to/verapdf
D=../trial
python test/validate.py "$D/original.pdf" "$D/baseline.pdf" strip --pdfium --vera "$VERA" > "$D/A.json"
python test/validate.py "$D/adobe.pdf" "$D/repaired.pdf" repair --pdfium --vera "$VERA" > "$D/B.json"
python test/validate.py "$D/baseline.pdf" "$D/full.pdf" full --pdfium --vera "$VERA" > "$D/C.json"
python test/validate.py "$D/original.pdf" "$D/published-repair.pdf" repair --pdfium --vera "$VERA" > "$D/control.json"
```

Skip the B command until Adobe input exists. Also compare B against A to identify any changes introduced by Acrobat. Inspect **both** `regressionPass` and `veraPDF.failures`. Exit status reflects project checks. A passing regression suite can coexist with unresolved PDF/UA issues. Use `--expect-ua yes` for an identified output and `--expect-ua no` for a withheld or stripped one. With `--expect-ua yes --vera`, a machine validation failure also fails the regression run. The default auto setting verifies any identifier it finds. Strip always forbids identification.


## Regression checks

- Import a folder containing tagged and untagged PDFs. Check that Auto routes them separately and that a failed file does not prevent the others from exporting.
- Check the suggested titles. Apply a shared city and date, edit one title and switch documents. Verify that each title, summary preference and download name stays with its file.
- Download the default ZIP and check for PDFs only. Enable JSON reports and compare each report fingerprint with its PDF. Test duplicate names and a custom ZIP name.
- Confirm that a printed arithmetic difference triggers a caution without changing a value. Enable the optional strict totals setting and process again to check the identification decision.
- On a test copy with a known stray glyph, verify automatic removal, open Review glyphs, clear the selection and apply to restore it. Select all eligible and apply once to remove it again. Verify the surrounding text, rerun after a title change and check that the deletion persists. Reimport the original to reset it.

## Version 0.4 development results

61 Node tests passed. The project checks below cover 36 public reports and 98 exports. Each input was stripped, each stripped file went through Full and every tagged original went through Repair. Independent checks compared text, financial cells, structure and links as applicable. All 1,011 exported pages matched the corresponding originals pixel for pixel at 96 dpi in both MuPDF and PDFium. These are development fixtures across the release cycle. Proprietary checkers and private work files were outside this test.

| Sample group | Reports | Strip | Full | Repair | Matched pages per renderer |
| --- | ---: | ---: | ---: | ---: | ---: |
| Sample A | 1 | 1 | 1 | 1 | 96 |
| Sample B | 21 | 21 | 21 | 21 | 126 |
| Sample C | 14 | 14 | 14 | 4 | 789 |

The independent veraPDF 1.30.4 PDF/UA-1 profile checked 62 tagged exports. Eighteen passed the machine checks. The other 44 had identification withheld. Some also had font or character mapping problems. A visual match alone cannot establish accessibility.

## Earlier preflight in version 0.3

See [coverage and calibration](PREFLIGHT.md). After running the installed PAC 3, use **Results → Record PAC 3 results** on the exact export and download its JSON. Keep the official report separately. Check whether the normal download includes a PDF/UA-1 identifier. The application reports this separately from the manual PAC 3 observations.

Each sample returned 88 local entries in 11 groups. Counts below show affected checks. They include project requirements and are independent of checker failure counts. Manual, untested and inapplicable checks are tracked separately.

| File | Issues | Cautions | Manual | Untested |
| --- | ---: | ---: | ---: | ---: |
| Sample A original | 0 | 6 | 4 | 5 |
| Sample A repair or full | 0 | 4 | 4 | 4 |
| Sample C original | 8 | 10 | 4 | 3 |
| Sample C repair or full | 2 | 2 | 4 | 3 |

The initial Sample A grid is a useful example of why the review step matters. Automatic checks found no hard issue on the input, despite many visible tables being outside recognizable tagged grids. Its repaired and full copies have 147 tables. Each has one freshly verified identification in XMP. Review the possible OCR discrepancy in the printed link, totals, bookmark volume and headers that apply through other headers. Check the same indirect header relationships in Sample C, plus the character on page 6.

The independent validator followed 3,600 explicit header references per tagged Sample C output. Of these, 400 originate on TH cells and 3,200 on TD cells. It checked 40 history records, spanning notes and total pairs. The browser checked fiscal positions for 1,002 and 194 amounts respectively. The synthetic tests include a wrong-year reference to another valid header, a misassigned note and a horizontally shifted figure.

Repair discarded 183 and 1,424 obsolete attribute fields, respectively. Poppler still produced 152 and 1,178 structure warnings about retained line height or border color attributes. The full outputs produced none. Treat these as compatibility observations for review with the installed checkers.

## Earlier Sample A and Sample C comparison

The development run used veraPDF 1.30.4. Each cell below gives **failed rules / failed checks**. A failure count can include many instances of the same issue.

| Input or result | Sample A | Sample C |
| --- | ---: | ---: |
| Published original | 0 / 0 | 2 / 7 |
| A · Stripped | 6 / 6,686 | 7 / 1,157 |
| B · Fresh Acrobat tags then repair | Pending | Pending |
| C · Full auto-tagging | 0 / 0 | 2 / 2 |
| Published original then repair | 0 / 0 | 2 / 2 |

Trial A intentionally removes tagging. Both tagged Sample A outputs passed all 106 machine rules. The Sample C files retain an original `.notdef` glyph on page 6, so the app withheld their PDF/UA identification. This accounts for the other failed check. The original Sample A file passed veraPDF despite having only five Table elements. Automated checks cannot establish whether all visible data has the right semantics.

All six app exports passed the project checks. Across 120 exported pages, MuPDF and PDFium each produced identical pixels to the original at 96 dpi. Extracted text, non-markup drawing and text operands, dimensions, font resources and link targets were preserved. Both tagged paths tested yielded these **final totals**. The app's change counts may be lower when existing elements survive.

| Measure | Sample A | Sample C |
| --- | ---: | ---: |
| Landscape pages, 792 × 612 pt | 32 | 8 |
| H1 / cover list items / linked annotations | 1 / 8 / 2 | 1 / 8 / 2 |
| Tables with summaries / rows | 147 / 852 | 9 / 158 |
| Empty data cells | 5,343 | 827 |
| Amount runs in cells / negative runs | 1,002 / 14 | 194 / 40 |

These counts are specific to these editions. The validator checks geometry against fiscal headers and row labels, individual monetary text runs, spans, header references, MCIDs, parent trees, annotation objects and content coverage. Its geometric tolerances cannot prove every association. Changed templates, split monetary strings, custom settings and unusual OCR can require separate review.

## Checker and human review

Run [Acrobat's checker](https://helpx.adobe.com/acrobat/desktop/make-pdfs-accessible/create-and-check-accessible-pdfs/create-verify-pdf-accessibility.html) under **Prepare for accessibility → Check for accessibility**, with applicable checks enabled. Then run the installed **PAC 3** on the same saved copy. [PAC's website](https://pac.pdf-accessibility.org/en) may offer a newer release. Record the actual version. Save both detailed reports before fixing anything.

- Check permissions, text availability, document title and language, bookmarks, tag coverage, annotation tagging, tab order, encoding, headings, lists, table regularity and summaries. Review PAC's structure and screen reader previews alongside the [Matterhorn Protocol 1.1](https://pdfa.org/resource/the-matterhorn-protocol/).
- Navigate by keyboard and screen reader. Confirm a single H1, logical H2/H3 nesting, the correct numbered notes, link labels and destinations, and project identifiers and descriptions before funding. Check contrast and meaningful figures visually. Confirm repeated headers and rules stay out of the reading order.
- In each table, compare amounts with their printed source, phase and fiscal year. Check negative signs, real zeros, empty cells, totals, scopes and editable summaries. Use [W3C PDF6](https://www.w3.org/WAI/WCAG21/Techniques/pdf/PDF6) and [PDF11](https://www.w3.org/WAI/WCAG21/Techniques/pdf/PDF11) for table and link review.

For each B/C pair, record remaining failures by checker and category, wrong or missing cells, headings, links, reading-order issues, visual differences, auto-tagging time, app processing time and hands-on correction minutes. Prefer the method that preserves all content and yields correct associations with the least verified manual work. No timing advantage for genuine Adobe repair has been established.

**Finalize on a separate copy.** Resolve outstanding semantic, OCR and encoding problems. Verify metadata and bookmark quality. Verify the identification on the final copy. An eligible export already has the identifier. If withheld, resolve the underlying issue before making a conformance claim. Rerun Acrobat, PAC 3, human checks and `verapdf --flavour ua1 final.pdf`. Keep the final reports with the reviewed PDF.

## Browser checks and measured processing times

After building, run the following optional checks. Use a Python environment with Playwright installed. The optional --originals tests expect the exact reference fixtures and page counts. Use the synthetic tests if those files are unavailable. The browser test also runs with synthetic inputs if you omit the originals. Supply a local axe-core script with the optional **--axe** switch to audit the web interface.

~~~sh
python -m pip install playwright
python -m playwright install chromium
python test/browser.py
python test/browser.py --originals ../sample-a.pdf ../sample-c.pdf
npm run offline
python test/browser.py --offline ../PDF-Remediator.html --originals ../sample-a.pdf ../sample-c.pdf
~~~

An offline Chromium run with other tests running concurrently gave the following worker times, including reopening the export and checking the final identifier where applicable. These are observations on these editions. They exclude preview, queue time, Acrobat processing, downloading and manual review.

| Mode | Sample A | Sample C |
| --- | ---: | ---: |
| Strip | 2.32 s | 3.32 s |
| Published-file repair | 10.59 s | 3.37 s |
| Full from stripped | 12.86 s | 1.59 s |

All 38 Node tests in the earlier two-format run passed. The browser suite exercised the self-contained Pages build in Chromium and Playwright WebKit. An offline Chromium session produced all six test exports. Browser tests checked the file fingerprints, preflight filters and downloads. Synthetic fixtures also exercised the separate observation fields and batch isolation. The tested Chromium interface states had no detected axe-core violations. WebKit on Linux provides additional browser coverage. Native Safari, Edge, desktop screen readers and actual Adobe auto-tags still need field testing. Output PDF semantics must be checked separately from the web interface.
