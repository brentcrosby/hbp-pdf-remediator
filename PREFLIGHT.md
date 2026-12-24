# Local preflight and PAC 3 comparison

Version 0.3.0 · December 23, 2026

[Open HBP Remediator](https://brentcrosby.github.io/hbp-pdf-remediator/). Process a public test report, select its **Results** and open **Local check details**. Filter by issues, cautions, manual checks, untested items or all checks. The comparison counts affected checks once each. Detail rows show occurrence counts and a bounded set of examples. The initial comparison includes the input's existing defects. The detail list describes the export. Download **Report (.json)** to see both lists and changes by check ID.

The app reads the input and saved PDF independently of the planned edits. The checker and writer share the underlying PDF readers, so common parsing errors are possible. There is no PAC binary, service, proprietary code or certification in this app. A comparison is only available when both scans complete. Each export starts without inherited PDF/UA claims. After local validation, eligible Repair and Full downloads receive a new PDF/UA-1 identifier automatically. If withheld, a metadata issue can remain even when the structure improves. See the [eligibility rules](ARCHITECTURE.md#automatic-pdfua-1-identification). Stripped copies deliberately trigger tagging issues.

## Why the tests are organized this way

The [2018 presentation by Markus Erle of axes4](https://www.iktforum.at/fileadmin/2018/2018-07-10_ikt-forum-2018_pac3_pdfua.pdf) shows a version 3.0.7.0 report on slide 8 with 107 automatic criteria. Slide 9 describes the table header association check. Slide 20 lists concrete error examples. The [publisher's 3.0.8.0 example on page 28](https://www.axes4.com/_Resources/Persistent/3/a/d/9/3ad9c0441318a8a12a6d002a1cf87b42fae55635/axesWord_Guide_EN_QuickStart_V22-08-04.pdf#page=28) shows the eleven English categories.

The independent tests group related conditions, add HBP-specific checks and include explicit human or unsupported items. The number of rows cannot be divided by 107 to calculate coverage. A single PDF defect can trigger several checks. Each output names its basis. The evidence for specific PAC behaviors comes from public reports and documentation, with decision rules independently implemented. No binary analysis or official PAC run was performed.

- **Matterhorn** numbers reference the PDF Association's [Matterhorn Protocol 1.1](https://pdfa.org/wp-content/uploads/2021/04/Matterhorn-Protocol-1-1.pdf), available under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Descriptions are paraphrased and some tests cover only part of a condition. Version 1.1 postdates PAC 3. It gives a traceable reference for comparing results, without establishing version parity.
- **PAC 3 example** denotes an observation in published examples. See also the historical [figure placement warning](https://accessible-pdf.info/en/tutorials/word/image-as-block-element/) and [table nesting example](https://accessible-pdf.info/en/tutorials/word/tagged-table-lines/). Current [publisher guidance for orphan headers](https://support.axes4.com/hc/en-us/articles/7371462228370-Table-header-cell-has-no-associated-subcells) helps interpret this behavior.
- **HBP** marks project requirements and diagnostics such as a single H1, table summaries and amount checks. The headers-only path and compatibility checks are local review heuristics. Other entries identify general integrity tests or scope limits.
- The publisher's [version history](https://pac.pdf-accessibility.org/en/download) distinguishes PAC 3 from later WCAG, quality and AI checks. The [FAQ](https://pac.pdf-accessibility.org/en/resources/faq) describes the lack of a batch CLI.

## How to interpret a result

**Issue** means this implementation detected a condition. A basis of **HBP** identifies a project-specific check. **Caution** means investigate before changing the PDF. **No issue detected** applies only to the stated test. **Not applicable** means the relevant target was absent or the template did not apply. **Untested** indicates a coverage gap. **Manual** requires human verification. A run with no issues cannot establish compliance. Ambiguous cases can be missed, and a local issue can be a false positive.

| Area | Implementation and boundary |
| --- | --- |
| PDF Syntax | Header and ending, graphics and marked sequence balance. The parser can recover malformed structures. Full syntax validation remains external. |
| Fonts | Rendering mode, common font embedding, simple ToUnicode mappings, selected invalid characters and Windows Unicode format-4 glyph tests on simple nonsymbolic WinAnsi TrueType fonts. See [OpenType mapping reference](https://learn.microsoft.com/en-us/typography/opentype/spec/cmap). No blanket embedding failure for invisible OCR. Other fonts, widths, licensing and mappings require independent checks. |
| Content | Counts painted operations outside an artifact or a reachable tag, checks artifact nesting and compares selected money tokens and URL-shaped link text. Extraction uses the HBP reader. It cannot verify source OCR, visual intent or layout accuracy. |
| Embedded Files | File specification names F and UF when EF is present. Attachment bytes are never opened. |
| Natural Language | Default, tag overrides and basic language inheritance. A valid declaration can still describe the wrong language. |
| Structure Elements | Heading levels and mixing, note IDs, common list and table nesting, figures, cell spans, scoped and explicit header relationships, link ownership. |
| Structure Tree | Parent pointers, MCID reachability, ID and ParentTree consistency, OBJR ownership, selected retained private attributes. Exotic object hierarchies require separate inspection. |
| Role Mapping | Checks mapping termination, loops, custom roles and remapped standard roles. Confirm semantic appropriateness by hand. |
| Alternate Descriptions | Figure Alt or ActualText, and a separate link Contents test even if the owner's Alt exists. |
| Metadata | UTF-8 catalog XML parsed by namespace for title and PDF/UA-1 part identification. The final scan checks the identifier in the downloaded file. |
| Document Settings | MarkInfo, Suspects, DisplayDocTitle, Tabs on annotated pages, layer settings and bookmark heuristics. Encrypted inputs fail to open. |

The grid algorithm expands positive RowSpan and ColSpan values, checks row occupancy, validates local header IDs on TH and TD, then follows explicit references or infers left and top headings for ordinary grids. A TH with no path to any TD is distinct from a heading applying to other headings that in turn describe data. Both situations merit review. Complex scopes, nonstandard ordering or unsupported fonts may need manual interpretation. On recognized financial grids the checker compares each supported whole-dollar text run with the printed column centers. It counts zeroes and signed amounts. For Phase Funding Details it also checks the exact combination of project, phase, source and year headings, including spanning history notes and total pairs. A valid header ID can still refer to the wrong record. The totals heuristic covers recognized whole-dollar summary rows. Never alter a financial figure merely to remove an alert.

## Identification in the report

The `pdfUa1` record reports `included`, `withheld`, `disabled` or `stripped`, the reason and any blocking check IDs. `identified` records whether this export contains the identifier. No status asserts that a human or desktop checker approved the PDF. Keep the original PDF and check the exact saved copy.

## Calibrate against the installed checker

1. Keep the exact export and JSON together. The output SHA-256 in **Record PAC 3 results** and the JSON identifies the PDF when supported by the browser. A subsequent save in another program changes the bytes.
2. Run PAC 3 on that PDF. Record its exact version and use its detailed results to capture each warning or error, the page, the affected object and how to reproduce it. Retain the original PAC report locally. Run Acrobat on the same bytes.
3. In the app expand **Record PAC 3 results**. Enter your observations and the counts from that PAC run. Save **Report (.json)** or **Download ZIP** before reprocessing, removing the file or leaving the page. Blank fields remain unknown. User observations are kept in a separate `pac3Review` object and never affect the automatic result. The application always sets `pac3Executed` to false.
4. Compare individual causes and locations. Note where PAC alone or this checker alone found a problem. Counts can differ because the programs group findings differently. Inspect the page transitions, row and column headers, empty cells, signed amounts, notes and links with PAC's structure and screen reader previews. Verify contrast and keyboard use separately.
5. Reproduce discrepancies with fictional data and add both failing and corrected cases in `test/preflight.test.js`. Keep real reports outside the repository. See [the test guide](TESTING.md) for the Adobe trial, independent verification and finalization.

## Developer checks

Use Node.js 24. Run `npm ci` and `npm test` from the repository root. For a read-only scan of a previously saved file from the terminal, substitute a local input path in the following command.

~~~sh
node --input-type=module -e '
  import { readFile } from "node:fs/promises"
  import { scan } from "./src/check.js"
  console.log(JSON.stringify(await scan(new Uint8Array(await readFile(process.argv[1]))), null, 2))
' ../example.pdf > ../local-review.json
~~~

Use `verapdf --flavour ua1 --format xml file.pdf` with [veraPDF](https://verapdf.org/) for a separate standards check and `pdfinfo -struct file.pdf` for a Poppler inspection. Only the installed PAC 3 can establish its own verdict.

Reports and observations may contain document details. Save them locally and follow [the privacy guidance](PRIVACY.md). This independent experimental tool has no government affiliation or endorsement.
