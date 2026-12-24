# PDF Remediator

PDF Remediator is an independent, experimental browser tool for repairing accessibility tags in PDFs with supported layouts. Files stay on your device. Verify each export before distribution. No government affiliation or endorsement.

## Try it

[Open the live application](https://brentcrosby.github.io/pdf-remediator/). The app compares the original and exported files using a [local preflight](PREFLIGHT.md) based on published PAC 3 examples, PDF/UA-1 failure conditions and project requirements. It includes separate manual checks and coverage gaps. Optional PAC observations are saved with the output fingerprint in downloaded reports.

Select **Choose folder** or drop a folder onto Documents. Subfolders are included. Check the file list before processing. Select **Auto** to repair tagged files and fully tag untagged files in the same run. Choose **Process PDFs**, then **Download ZIP**. ZIPs contain only PDFs by default. Enable **Include JSON reports in ZIP** before downloading to add matching reports. Individual reports remain available. Check for skipped files or errors before treating a batch as complete.

You can also select individual PDFs. Inspect the original pages and the detected format. Choose a mode and select **Process PDFs**. Review each result, save the new PDF and JSON report, or use **Download ZIP** for multiple results. The input is read-only.

| Mode | When to use it | What changes |
| --- | --- | --- |
| Repair existing tags | Recommended starting point for an Acrobat-tagged copy | Compares old associations to the layout, reuses compatible elements and corrects mismatched regions. Refreshes page markup and reverse indexes. |
| Auto | A mixed batch | Detects each cover and routes by tag status. Always reconstructs tables. Never strips a tagged input. |
| Full auto-tagging | Experimental. Use an untagged file. | Derives a new structure from original text and graphic operations. |
| Strip tags | Creates a separate testing baseline | Removes structure, marked-content identifiers, reverse associations and previous PDF/UA identification. The result is deliberately inaccessible. |

**PDF/UA-1 identification is part of the normal download.** Leave all nine remediation options on. Each Repair or Full export removes inherited claims and checks its new structure. Eligible files get a fresh XMP identifier automatically. The result panel and JSON explain the decision per file, including in batches. Strip, limited repair and partial configurations never add an identifier. If checks block identification, the verified repair is still available when safe.

The identifier is a conformance claim. Local checks alone cannot establish accessibility. Keep exports in testing until the technical and human reviews are complete. **Acrobat Pro and PAC 3 verification remain outstanding.** See [the test guide](TESTING.md) for official report links, the matched trial, remaining checks and finalization.

### Set the PDF title

Select a PDF in Documents to review the title suggested from its filename and contents. Check the suggested fields before processing.

Edit any of the three fields to rebuild the title, or type directly in **Final PDF title**. Editing a part replaces any freeform title. **Reset suggestion** restores the original suggestion for this file. Fill in missing parts if a place or a single valid date could not be inferred.

The title fills the document title, description (Subject) and keywords. **Use this title for all table summaries** starts checked and replaces existing summaries as well. Clear it to use normal table-specific summaries, which can help readers distinguish funding grids. Leave the title blank for the original automatic behavior.

By default, edits affect the selected document only. For a mixed batch, load all PDFs, choose **Auto**, then enter a city and valid YYYYMMDD date on one file. **Apply city and date to all** replaces final titles throughout the current queue, including custom titles. Each file retains its own document label and summary preference. Files without a label are skipped. You can still edit individual titles afterward.

The title editor controls metadata. It leaves the printed heading, filename and page content intact. The metadata and summary switches still apply. Strip ignores the override. After changing a title, process the file again before downloading.

### Names and glyph review

Enable **Use PDF titles as filenames** to name downloaded PDFs after their titles. This also applies to ZIP contents and the matching report names. Files without an applied title keep their original names. Invalid filename characters are replaced and long names may be shortened.

Both filename options start off. Downloads keep the original PDF name, including its extension. Save outputs to a separate directory to avoid replacing originals. A browser can add a number to resolve conflicts. For duplicate names the ZIP uses separate numbered folders. Enable **Rename output PDFs by mode** to append the processing mode to either naming style.

The batch finishes before the glyph dialog opens. Check the highlighted detail against the original page. Choose **Keep glyph** or **Delete glyph from copy** for each isolated missing character. Closing keeps remaining characters. Reopen the dialog from **Review glyphs** in Results. A successful deletion regenerates that file and its report, including the PDF/UA decision. Keep any previous checker notes separately. Financial content, text with protected replacement semantics, OCR and uncertain mappings can require manual work. Review the affected page after any deletion. Confirmed deletions persist on repeat runs for that queued file with table reconstruction enabled. Remove and reimport the original to reset them. Strip and limited repair use the original content.

**Review printed totals** lists differences between printed amounts and their sums. Compare them against the source for rounding, OCR or data problems. The app preserves printed values. This arithmetic caution alone does not block PDF/UA identification by default. Enable **Withhold PDF/UA ID if totals differ** before processing for a stricter policy, including one-dollar differences. A missing glyph, an unverified fiscal column or a broken header association can still block it.

### Edited copies and diagnostics

An Acrobat save may leave layer settings or an attachment index even after tag removal. **PDF diagnostics** shows technical flags and a fixed failure category. Supported layers and passive attachments are preserved. A real portfolio requires opening its individual report. Strip can retain hidden text layers, while the tagging modes stop when visibility makes reading order uncertain. See [troubleshooting](PREFLIGHT.md#when-a-line-item-report-stops). Do not share a work PDF or full report to diagnose a technical flag.

## Validation

See the [testing guide](TESTING.md) for sample results, known limitations and steps to verify exports in Acrobat, PAC 3 and veraPDF.

## Local setup

Use Node.js 24 with npm. From the project root run the commands below.

~~~sh
npm ci
npm test
npm run dev
~~~

Open the loopback URL printed by Vite. PDF processing never needs a server. The development server only serves static application resources. To test the release build, run the following commands.

~~~sh
npm run build
python3 -m http.server 4173 --bind 127.0.0.1 --directory dist
~~~

Open [the local build](http://127.0.0.1:4173/). To package a self-contained desktop HTML file, run **npm run offline**. Open the resulting **PDF-Remediator.html** in the parent directory directly in your browser. No server, account, API key or internet access is needed for that copy. The offline packager is tied to the pinned Vite and PDF.js output and stops on unexpected asset changes.

## GitHub Pages

The build uses relative asset paths for a project site. The live site serves the self-contained **npm run offline** output as **docs/index.html**. To host a split build instead, publish the contents of **dist** as the site. No base URL, environment secrets or server-side routes are required. Source and documentation can live on the same branch with the release build in **docs**.

For a new public GitHub repository, **bash scripts/create-pages.sh** uses the active GitHub CLI account, builds and tests the project, then publishes an explicit list of project files and the static build. It stops if repository creation fails. Run it only when creating a new public project. An existing deployment can be updated by copying the new build into its Pages directory and committing that release. Keep all input and output files outside the repository. See [GitHub Pages publishing sources](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site).

## Settings and limits

- Automatic detection checks the cover. Manual selection requires corroborating report text and layout. A mismatch stops export. Auto selects the template separately for each document and uses the experimental Full route only for untagged inputs.
- Default repair reconciles all known sections. Turning off table reconstruction in Repair selects a limited pass. It keeps the existing tag tree and page streams, handles an isolated main heading, summaries for exactly matched tables, existing link descriptions and document settings. It cannot fix a faulty grid or replace missing content associations. Full requires table reconstruction.
- One H1 remains mandatory when optional heading corrections are off. Turning off reading-order correction uses source section order while keeping the title first and rows coherent. Disabled options can leave incomplete results. Use the defaults for comparison.
- Match failures stop the affected file and allow the rest of the batch to continue. Unknown figures, unrecognized grids and layouts, split amounts, new encodings and complex input types may require Acrobat. No OCR engine, font replacement, external link checking or automatic visual contrast assessment is included.
- Source code is MIT licensed. See [third-party notices](THIRD-PARTY.txt), [processing and safety details](ARCHITECTURE.md), [privacy](PRIVACY.md) and [validation results](TESTING.md).
