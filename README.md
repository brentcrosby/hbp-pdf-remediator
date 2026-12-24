# HBP PDF Accessibility Remediator

An independent, experimental desktop browser tool for two Highway Bridge Program report layouts. No government affiliation or endorsement. Use public test documents and verify every result before relying on it.

## Try it

[Open the live application](https://brentcrosby.github.io/hbp-pdf-remediator/). Version 0.3 compares the original and exported files using a [local preflight](PREFLIGHT.md) based on published PAC 3 examples, PDF/UA-1 failure conditions and project requirements. It includes separate manual checks and coverage gaps. Optional PAC observations are saved with the output fingerprint in downloaded reports.

Select one or more reports or drop them on the Documents panel. Inspect the original pages and the detected format. Choose a mode and select **Process PDFs**. Review each result, save the new PDF and JSON report, or use **Download ZIP** for multiple results. The input is read-only.

| Mode | When to use it | What changes |
| --- | --- | --- |
| Repair existing tags | Recommended starting point for an Acrobat-tagged copy | Compares old associations to the layout, reuses compatible elements and corrects mismatched regions. Refreshes page markup and reverse indexes. |
| Full auto-tagging | Experimental. Use an untagged file. | Derives a new structure from original text and graphic operations. |
| Strip tags | Creates a separate testing baseline | Removes structure, marked-content identifiers, reverse associations and previous PDF/UA identification. The result is deliberately inaccessible. |

**PDF/UA-1 identification is part of the normal download.** Leave all nine remediation options on. Each Repair or Full export removes inherited claims and checks its new structure. Eligible files get a fresh XMP identifier automatically. The result panel and JSON explain the decision per file, including in batches. Strip, limited repair and partial configurations never add an identifier. If checks block identification, the verified repair is still available when safe.

The identifier is a conformance claim. Local checks alone cannot establish accessibility. Keep exports in testing until the technical and human reviews are complete. **Acrobat Pro and PAC 3 verification remain outstanding.** See [the test guide](TESTING.md) for official report links, the matched trial, remaining checks and finalization.

## Results on the two published reports

Both the repaired published originals and fully tagged baselines produced the following counts. Both public originals had existing tags. Neither is a fresh Adobe auto-tag test.

| Check | Lump Sum Backup | Line Item |
| --- | ---: | ---: |
| Pages | 32 | 8 |
| Tables before → after | 5 → 147 | 14 → 9 |
| Single H1 / linked annotations | 1 / 2 | 1 / 2 |
| Financial values checked in cells | 1,002 | 194 |
| Real blank data cells | 5,343 | 827 |
| PDF/UA-1 identifier | Included | Withheld |
| Remaining veraPDF UA-1 failed checks | 0 | 2 |

The nine Line Item tables include three multi-page Phase Funding Details histories. The engine found 46 previously unassociated monetary runs in the Lump Sum report. It retained all displayed figures, including 12 possible rounding or OCR discrepancies. Both tagged Lump Sum copies passed all 106 veraPDF UA-1 rules in the development test. An original page 6 font issue prevented automatic identification of the Line Item copies.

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

Open [the local build](http://127.0.0.1:4173/). To package a self-contained desktop HTML file, run **npm run offline**. Open the resulting **HBP-Remediator.html** in the parent directory directly in your browser. No server, account, API key or internet access is needed for that copy. The offline packager is tied to the pinned Vite and PDF.js output and stops on unexpected asset changes.

## GitHub Pages

The build uses relative asset paths for a project site. The live site serves the self-contained **npm run offline** output as **docs/index.html**. To host a split build instead, publish the contents of **dist** as the site. No base URL, environment secrets or server-side routes are required. Source and documentation can live on the same branch with the release build in **docs**.

For a new public GitHub repository, **bash scripts/create-pages.sh** uses the active GitHub CLI account, builds and tests the project, then publishes an explicit list of project files and the static build. It stops if repository creation fails. Run it only when creating a new public project. An existing deployment can be updated by copying the new build into its Pages directory and committing that release. Keep all input and output files outside the repository. See [GitHub Pages publishing sources](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site).

## Settings and limits

- Automatic detection checks the cover. Manual selection requires corroborating report text and layout. A mismatch stops export.
- Default repair reconciles all known sections. Turning off table reconstruction in Repair selects a limited pass. It keeps the existing tag tree and page streams, handles an isolated main heading, summaries for exactly matched tables, existing link descriptions and document settings. It cannot fix a faulty grid or replace missing content associations. Full requires table reconstruction.
- One H1 remains mandatory when optional heading corrections are off. Turning off reading-order correction uses source section order while keeping the title first and rows coherent. Disabled options can leave incomplete results. Use the defaults for comparison.
- Match failures stop the affected file and allow the rest of the batch to continue. Unknown figures, unrecognized grids and layouts, split amounts, new encodings and complex input types may require Acrobat. No OCR engine, font replacement, external link checking or automatic visual contrast assessment is included.
- Source code is MIT licensed. See [third-party notices](THIRD-PARTY.txt), [processing and safety details](ARCHITECTURE.md), [privacy](PRIVACY.md) and [validation results](TESTING.md).
