# Testing the HBP PDF remediator

**Acrobat Pro and PAC 3 have not been run.** The three AMBAG samples already contain tags. Repairing those files exercises the repair engine, but a matched trial with fresh Acrobat auto-tags is still pending. Use Repair first when you have a tagged document. Full Auto-Tagging remains experimental.

## Prepare matched trials for each template

Download [Lump Sum Backup, October 13, 2025](https://dot.ca.gov/-/media/dot-media/programs/local-assistance/documents/hbp/ambag/dist05-associationofmonterelumpsumbackup-20251013.pdf), [Lump Sum Item, March 18, 2026](https://dot.ca.gov/-/media/dot-media/programs/local-assistance/documents/hbp/ambag/dist05-associationofmonterelumpsumitem-20260318.pdf) and [Line Item, March 18, 2026](https://dot.ca.gov/-/media/dot-media/programs/local-assistance/documents/hbp/ambag/dist05-associationofmonterelineitem-20260318.pdf). Keep PDFs, checker reports and logs outside the repository. Use a local folder without cloud syncing. Leave the originals untouched.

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
python3 -m venv ../hbp-venv
. ../hbp-venv/bin/activate
python -m pip install -r test/requirements.txt
VERA=/path/to/verapdf
D=../trial
python test/validate.py "$D/original.pdf" "$D/baseline.pdf" strip --pdfium --vera "$VERA" > "$D/A.json"
python test/validate.py "$D/adobe.pdf" "$D/repaired.pdf" repair --pdfium --vera "$VERA" > "$D/B.json"
python test/validate.py "$D/baseline.pdf" "$D/full.pdf" full --pdfium --vera "$VERA" > "$D/C.json"
python test/validate.py "$D/original.pdf" "$D/published-repair.pdf" repair --pdfium --vera "$VERA" > "$D/control.json"
```

Skip the B command until Adobe input exists. Also compare B against A to identify any changes introduced by Acrobat. Inspect **both** `regressionPass` and `veraPDF.failures`. Exit status reflects project checks. A passing regression suite can coexist with unresolved PDF/UA issues. Use `--expect-ua yes` for an identified output and `--expect-ua no` for a withheld or stripped one. With `--expect-ua yes --vera`, a machine validation failure also fails the regression run. The default auto setting verifies any identifier it finds. Strip always forbids identification.

## Version 0.9 glyph review and totals

Confirm both optional switches start off. Download a ZIP and check for PDFs only, then enable JSON reports and download again. Enable the stricter totals setting, process the AMBAG Backup sample and confirm its differences block the ID. Disable it and reprocess to verify the ID returns.

Run `npm test` for a synthetic Line Item row with a $250 difference. Verify the source text and positions survive, the caution remains, and glyph errors and fiscal mismatches still block identification. The policy test also covers more findings than the 100 displayed examples.

The optional browser test with both public originals keeps the missing glyph, reopens review, deletes it and reprocesses after a title change. Check for one deletion, one PDF/UA identifier and no local issues on both Line Item downloads. Remove the file and import the original again to reset the decision.

The March AMBAG Line Item Repair copy after deletion and two other public Line Item Full exports (SACOG and Non-MPO) passed the veraPDF UA-1 profile. The latter two include dollar amounts inside narrative history notes. Neither PAC 3 nor Acrobat was run.

## Version 0.8 mixed batch titles

Load all three report types in Auto. Set Monterey and 20261102 on one file. Choose Apply city and date to all. Verify that each final title retains its own report type. Process and download the ZIP with both filename options off. Enable Use PDF titles as filenames and download again. Compare original and title-based names, matching JSON files, title metadata and summaries. Check that a per-file edit after applying the shared fields affects only that file and blocks stale downloads until reprocessing.

## Version 0.7 automatic titles

Use local copies of all three AMBAG formats. Name the Line Item copy `dist05-associationofmonterelineitem-20261102.pdf` and the Lump Sum Item copy `dist05-associationofmoneterelumpsumitem-20260318.pdf`. Verify **Monterey Line Item 20261102** and **Monterey Lump Sum Item 20260318**. The test date deliberately differs from the Line Item cover. Correct a city, switch files and return, then try Reset suggestion. Try a filename with two dates and verify the date needs manual entry.

The browser batch test on those public copies and the original Backup confirmed the ZIP filenames, metadata and 157 title-based table summaries. These checks do not validate PDF/UA or replace PAC 3 and Acrobat review.

## Version 0.6 title checks

Set a different title on each of two reports and leave a third blank. Disable title-based summaries on the second one. Switch files and verify each setting before processing. Check Title, Subject and Keywords in Acrobat, then inspect each table's Summary in Table Properties. Confirm that printed headings and filenames have stayed the same. A title changed after processing requires a fresh export.

The three AMBAG Repair tests used titles containing Unicode, ampersands and angle brackets. An independent pikepdf inspection found the specified document properties and all 157 matching table summaries. MuPDF found identical extracted page text and pixel renders across all 42 pages at 72 dpi. The veraPDF PDF/UA-1 profile passed the two lump sum formats. The Line Item control retained the known glyph and missing identification findings. Neither PAC 3 nor Acrobat was run here.

## Version 0.5 glyph and filename checks

Run the March 2026 AMBAG Line Item sample and another report together. Confirm the glyph prompt identifies page 6, code 0x00 after the October 2018 survey note. Keep it first and verify the issue remains. Open **Review glyphs**, confirm deletion and inspect the new file and report. Check both names in the ZIP with renaming off and on. Repeat from a stripped copy using Full.

Both modes retained 194 fiscal positions and passed all 106 veraPDF 1.30.4 UA-1 machine rules after the single deletion. In MuPDF at 144 dpi, each revised output differed from the original by 34 pixels inside that glyph on page 6. Other pages were unchanged. The ordinary preservation validator expects identical text and pixels, so use the unedited control for that test. Chromium and WebKit exercised the preview, Keep, re-opening, deletion, fresh identification, individual names and ZIP names. The Node suite passed 63 tests. PAC 3 and Acrobat remain pending.

## Version 0.4 folder regression

1. Put the three public reports linked above into one local folder, plus a non-PDF file. Choose the folder in Documents. Confirm the non-PDF is skipped. Choose **Auto** and verify three Repair routes before processing.
2. Select **Download ZIP**. Verify three PDFs and their matching JSON reports. Compare each report fingerprint to the corresponding exported PDF. The folders on disk must be unchanged.
3. Repeat with two stripped inputs and one tagged file. Expect two Full routes and one Repair. Also test duplicate basenames in subfolders. The ZIP should retain all successful files with separate folders for duplicate names. A blocked PDF must not contribute an old result to a new ZIP.
4. Run the validator above on each output. Use the correct original for the mode. Review each report separately in PAC 3 and Acrobat.

The offline Chromium folder runs with all three tagged AMBAG originals and with only Backup tagged produced six expected outputs. They matched the individually validated PDFs byte for byte. No external requests occurred. Separate synthetic cases cover empty indexes, named properties, visible and hidden layers, passive attachments, real portfolios, technical clipboard content and mixed batches.

### Version 0.4 development results

61 Node tests passed. The project checks below cover 36 public reports and 98 exports. Each input was stripped, each stripped file went through Full and every tagged original went through Repair. Independent checks compared text, financial cells, structure and links as applicable. All 1,011 exported pages matched the corresponding originals pixel for pixel at 96 dpi in both MuPDF and PDFium. These are development fixtures across the release cycle. Proprietary checkers and private work files were outside this test.

| Public layout | Reports | Strip | Full | Repair | Matched pages per renderer |
| --- | ---: | ---: | ---: | ---: | ---: |
| Lump Sum Backup | 1 | 1 | 1 | 1 | 96 |
| Lump Sum Item | 21 | 21 | 21 | 21 | 126 |
| Line Item | 14 | 14 | 14 | 4 | 789 |

The [public test list](#additional-public-samples) includes native FileMaker, shifted grids, OCR, different fiscal cycles and a Non-MPO layout. Full found 380 tables on the 375 original Line Item pages. All 21 Lump Sum Item editions had one table. Review OCR directly, especially the project count on the Merced sample.

The independent veraPDF 1.30.4 PDF/UA-1 profile ran on all 62 tagged exports. Both Backup exports, 12 Lump Sum Item exports and four Line Item exports passed its machine checks. The other 44 had identification withheld. For 30 scanned Item exports the only failed rule was the missing identifier. Some Line Item editions also had source font problems including missing glyphs, Unicode mapping problems or an inconsistent embedded CIDSet. Verify the specific report before release.

The AMBAG Lump Sum Item original had one undetermined table header association in veraPDF. Repair and Full each passed 106 rules. Both had two pages, one H1, five list items, one link, six table rows, 15 TH, 45 TD, 35 printed fiscal values including four negatives, and ten blank data cells. Three printed row totals differ by one dollar from the sum of displayed values. Original numbers remain unchanged.

## Earlier preflight in version 0.3

See [coverage and calibration](PREFLIGHT.md). After running the installed PAC 3, use **Results → Record PAC 3 results** on the exact export and download its JSON. Keep the official report separately. Check whether the normal download includes a PDF/UA-1 identifier. The application reports this separately from the manual PAC 3 observations.

Each sample returned 88 local entries in 11 groups. Counts below show affected checks. They include project requirements and are independent of checker failure counts. Manual, untested and inapplicable checks are tracked separately.

| File | Issues | Cautions | Manual | Untested |
| --- | ---: | ---: | ---: | ---: |
| Lump Sum Backup original | 0 | 6 | 4 | 5 |
| Lump Sum Backup repair or full | 0 | 4 | 4 | 4 |
| Line Item original | 8 | 10 | 4 | 3 |
| Line Item repair or full | 2 | 2 | 4 | 3 |

The initial Lump Sum grid is a useful example of why the review step matters. Automatic checks found no hard issue on the input, despite many visible tables being outside recognizable tagged grids. Its repaired and full copies have 147 tables. Each has one freshly verified identification in XMP. Review the possible OCR discrepancy in the printed link, totals, bookmark volume and headers that apply through other headers. Check the same indirect header relationships in Line Item, plus the character on page 6.

The independent validator followed 3,600 explicit header references per tagged Line Item output. Of these, 400 originate on TH cells and 3,200 on TD cells. It checked 40 history records, spanning notes and total pairs. The browser checked fiscal positions for 1,002 and 194 amounts respectively. The synthetic tests include a wrong-year reference to another valid header, a misassigned note and a horizontally shifted figure.

Repair discarded 183 and 1,424 obsolete attribute fields, respectively. Poppler still produced 152 and 1,178 structure warnings about retained line height or border color attributes. The full outputs produced none. Treat these as compatibility observations for review with the installed checkers.

## Earlier Backup and Line Item comparison

The development run used veraPDF 1.30.4. Each cell below gives **failed rules / failed checks**. A failure count can include many instances of the same issue.

| Input or result | Lump Sum Backup | Line Item |
| --- | ---: | ---: |
| Published original | 0 / 0 | 2 / 7 |
| A · Stripped | 6 / 6,686 | 7 / 1,157 |
| B · Fresh Acrobat tags then repair | Pending | Pending |
| C · Full auto-tagging | 0 / 0 | 2 / 2 |
| Published original then repair | 0 / 0 | 2 / 2 |

A intentionally removes tagging. Both tagged Lump Sum outputs passed all 106 machine rules. The Line Item files retain an original `.notdef` glyph on page 6, so the app withheld their PDF/UA identification. This accounts for the other failed check. The original Lump Sum file passed veraPDF despite having only five Table elements. Automated checks cannot establish whether all visible data has the right semantics.

All six app exports passed the project checks. Across 120 exported pages, MuPDF and PDFium each produced identical pixels to the original at 96 dpi. Extracted text, non-markup drawing and text operands, dimensions, font resources and link targets were preserved. Both tagged paths tested yielded these **final totals**. The app's change counts may be lower when existing elements survive.

| Measure | Lump Sum Backup | Line Item |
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
- **Lump Sum Backup** uses page images with existing OCR. Check project numbers on pages 5, 11, 17, 18 and 31. Twelve row totals on pages 5, 9, 11, 12, 17 and 32 differ from the displayed sums. Investigate rounding and OCR against the source. Review the unusually large bookmark tree.
- **Lump Sum Item** has five notes, one annotated link and a construction funding grid. Check the agency, project count, fiscal headings, signed amounts, empty cells and total differences.
- **Line Item** has three cross-page Phase Funding Details tables with 40 history records. Verify the source rows, phase and project spans, reimbursement rates, dates, notes and total pairs across page breaks. Investigate the page 6 glyph after the Fall 2018 survey note against the authoritative source before correcting it.

For each B/C pair, record remaining failures by checker and category, wrong or missing cells, headings, links, reading-order issues, visual differences, auto-tagging time, app processing time and hands-on correction minutes. Prefer the method that preserves all content and yields correct associations with the least verified manual work. No timing advantage for genuine Adobe repair has been established.

**Finalize on a separate copy.** Resolve outstanding semantic, OCR and encoding problems. Verify metadata and bookmark quality. Verify the identification on the final copy. An eligible export already has the identifier. If withheld, resolve the underlying issue before making a conformance claim. Rerun Acrobat, PAC 3, human checks and `verapdf --flavour ua1 final.pdf`. Keep the final reports with the reviewed PDF.

## Browser checks and measured processing times

After building, run the following optional checks. Use a Python environment with Playwright installed. Substitute your own local input paths. The browser test also runs with synthetic inputs if you omit the originals. Supply a local axe-core script with the optional **--axe** switch to audit the web interface.

~~~sh
python -m pip install playwright
python -m playwright install chromium
python test/browser.py
python test/browser.py --originals ../lump.pdf ../line.pdf
npm run offline
python test/browser.py --offline ../HBP-Remediator.html --originals ../lump.pdf ../line.pdf
~~~

An offline Chromium run with other tests running concurrently gave the following worker times, including reopening the export and checking the final identifier where applicable. These are observations on these editions. They exclude preview, queue time, Acrobat processing, downloading and manual review.

| Mode | Lump Sum Backup | Line Item |
| --- | ---: | ---: |
| Strip | 2.32 s | 3.32 s |
| Published-file repair | 10.59 s | 3.37 s |
| Full from stripped | 12.86 s | 1.59 s |

All 38 Node tests in the earlier two-format run passed. The browser suite exercised the self-contained Pages build in Chromium and Playwright WebKit. An offline Chromium session produced all six test exports. Browser tests checked the file fingerprints, preflight filters and downloads. Synthetic fixtures also exercised the separate observation fields and batch isolation. The tested Chromium interface states had no detected axe-core violations. WebKit on Linux provides additional browser coverage. Native Safari, Edge, desktop screen readers and actual Adobe auto-tags still need field testing. Output PDF semantics must be checked separately from the web interface.

## Additional public samples

The links below identify the public editions used for additional tests. Filenames include cycle dates. Keep downloaded reports and derived files outside the repository.

### Line Item

- [Butte · 20250324](https://dot.ca.gov/-/media/dot-media/programs/local-assistance/documents/hbp/bcag/dist03-buttecountyassociatilineitem-20250324.pdf)
- [Fresno · 20251013](https://dot.ca.gov/-/media/dot-media/programs/local-assistance/documents/hbp/cofcg/dist06-counciloffresnocountlineitem-20251013.pdf)
- [MTC · 20250324](https://dot.ca.gov/-/media/dot-media/programs/local-assistance/documents/hbp/mtc/dist04-metropolitantransporlineitem-20250324.pdf)
- [Non-MPO · 20250324](https://dot.ca.gov/-/media/dot-media/programs/local-assistance/documents/hbp/rural/nonmporegionlineitem-20250324.pdf)
- [Orange · 20251013](https://dot.ca.gov/-/media/dot-media/programs/local-assistance/documents/hbp/orange/dist12-orangecountytransporlineitem-20251013.pdf)
- [Riverside · 20251013](https://dot.ca.gov/-/media/dot-media/programs/local-assistance/documents/hbp/riverside/dist08-riversidecountytranslineitem-20251013.pdf)
- [SACOG · 20251013](https://dot.ca.gov/-/media/dot-media/programs/local-assistance/documents/hbp/sacog/dist03-sacramentoareacouncilineitem-20251013.pdf)
- [San Bernardino · 20251013](https://dot.ca.gov/-/media/dot-media/programs/local-assistance/documents/hbp/sanbernardino/dist08-sanbernardinoassocialineitem-20251013.pdf)
- [SANDAG · 20251013](https://dot.ca.gov/-/media/dot-media/programs/local-assistance/documents/hbp/sandag/dist11-sandiegoassociationolineitem-20251013.pdf)
- [SJCOG · 20230322](https://dot.ca.gov/-/media/dot-media/programs/local-assistance/documents/hbp/2023/mar/line/dist10-sanjoaquincountycounlineitem-20230322.pdf)
- [SLOCOG · 20251013](https://dot.ca.gov/-/media/dot-media/programs/local-assistance/documents/hbp/slocog/dist05-sanluisobispocouncillineitem-20251013.pdf)
- [STANCOG · 20251013](https://dot.ca.gov/-/media/dot-media/programs/local-assistance/documents/hbp/stancog/dist10-stanislausareaassocilineitem-20251013.pdf)
- [TCAG · 20251013](https://dot.ca.gov/-/media/dot-media/programs/local-assistance/documents/hbp/tcag/dist06-tularecountyassociatlineitem-20251013.pdf)

### Lump Sum Item

- [Butte · 20260318](https://dot.ca.gov/-/media/dot-media/programs/local-assistance/documents/hbp/bcag/dist03-buttecountyassociatilumpsumitem-20260318.pdf)
- [Fresno · 20251013](https://dot.ca.gov/-/media/dot-media/programs/local-assistance/documents/hbp/cofcg/dist06-counciloffresnocountlumpsumitem-20251013.pdf)
- [Imperial · 20260318](https://dot.ca.gov/-/media/dot-media/programs/local-assistance/documents/hbp/imperial/dist11-imperialvalleyassocilumpsumitem-20260318.pdf)
- [Kings · 20251013](https://dot.ca.gov/-/media/dot-media/programs/local-assistance/documents/hbp/kcag/dist06-kingscountyassociatilumpsumitem-20251013.pdf)
- [Madera · 20250324](https://dot.ca.gov/-/media/dot-media/programs/local-assistance/documents/hbp/mctc/dist06-maderacountytransporlumpsumitem-20250324.pdf)
- [Merced · 20250324](https://dot.ca.gov/-/media/dot-media/programs/local-assistance/documents/hbp/mcag/dist10-mercedcountyassociatlumpsumitem-20250324.pdf)
- [MTC · 20250324](https://dot.ca.gov/-/media/dot-media/programs/local-assistance/documents/hbp/mtc/dist04-metropolitantransporlumpsumitem-20250324.pdf)
- [Non-MPO · 20251013](https://dot.ca.gov/-/media/dot-media/programs/local-assistance/documents/hbp/rural/nonmporegionlumpsumitem-20251013.pdf)
- [Orange · 20260318](https://dot.ca.gov/-/media/dot-media/programs/local-assistance/documents/hbp/orange/dist12-orangecountytransporlumpsumitem-20260318.pdf)
- [Riverside · 20251013](https://dot.ca.gov/-/media/dot-media/programs/local-assistance/documents/hbp/riverside/dist08-riversidecountytranslumpsumitem-20251013.pdf)
- [SACOG · 20251013](https://dot.ca.gov/-/media/dot-media/programs/local-assistance/documents/hbp/sacog/dist03-sacramentoareacouncilumpsumitem-20251013.pdf)
- [San Bernardino · 20251013](https://dot.ca.gov/-/media/dot-media/programs/local-assistance/documents/hbp/sanbernardino/dist08-sanbernardinoassocialumpsumitem-20251013.pdf)
- [SANDAG · 20260318](https://dot.ca.gov/-/media/dot-media/programs/local-assistance/documents/hbp/sandag/dist11-sandiegoassociationolumpsumitem-20260318.pdf)
- [SBCAG · 20251013](https://dot.ca.gov/-/media/dot-media/programs/local-assistance/documents/hbp/sbcag/dist05-santabarbaracountyaslumpsumitem-20251013.pdf)
- [Shasta · 20251013](https://dot.ca.gov/-/media/dot-media/programs/local-assistance/documents/hbp/shasta/dist02-shastacountyregionallumpsumitem-20251013.pdf)
- [SJCOG · 20251013](https://dot.ca.gov/-/media/dot-media/programs/local-assistance/documents/hbp/sjcog/dist10-sanjoaquincountycounlumpsumitem-20251013.pdf)
- [SLOCOG · 20251013](https://dot.ca.gov/-/media/dot-media/programs/local-assistance/documents/hbp/slocog/dist05-sanluisobispocouncillumpsumitem-20251013.pdf)
- [STANCOG · 20251013](https://dot.ca.gov/-/media/dot-media/programs/local-assistance/documents/hbp/stancog/dist10-stanislausareaassocilumpsumitem-20251013.pdf)
- [TCAG · 20251013](https://dot.ca.gov/-/media/dot-media/programs/local-assistance/documents/hbp/tcag/dist06-tularecountyassociatlumpsumitem-20251013.pdf)
- [Ventura · 20260318](https://dot.ca.gov/-/media/dot-media/programs/local-assistance/documents/hbp/ventura/dist07-venturacountytranspolumpsumitem-20260318.pdf)
