# Privacy and scope

This independent proof of concept is designed for public test reports. It carries no government approval. Follow your employer’s rules before using it for work.

## What leaves the device

The hosted build requests static application resources such as scripts, fonts and local image decoders. The host can receive standard web request information such as an IP address and browser headers. The app does not put document information into those requests, URLs, referrers or analytics. It has no PDF upload route, backend, document database, login, API key, crash reporter, advertising or external AI. The self-contained HTML includes all assets and can run with networking disabled.

User files are read through the browser file API. PDF.js receives a private byte copy for a canvas preview. The app never embeds a live PDF viewer or follows document links. Extraction, tag analysis, rewriting, output checks and ZIP generation run in the browser. The web page disallows fetch and form submissions via its content security policy. JavaScript workers contain local processing code and are terminated after each job. The app ships its own preview worker and decoders. No cloud library or server process receives a PDF.

## What stays on the device

Folder selection includes subfolders. A browser may describe the picker as an upload. The page reads selected files locally and skips non-PDF files. Folder paths are omitted from the displayed queue, report names and ZIP entries. Check the queue and remove any PDFs you did not intend to process.

**Copy diagnostics** writes only fixed technical labels, counts and any failure category shown in the diagnostic panel to the clipboard. It excludes filenames, report text, metadata values, attachment labels, layer titles and raw errors. The app never submits the diagnostics. Review them before sharing and consider any clipboard syncing on your device. Full JSON reports and ZIP downloads require the same care as the source documents.

Original files remain untouched. The queue and output bytes are held in memory. There is no app-level persistent storage, localStorage, IndexedDB or service worker. Removing a document drops its queue entry. Close the tab to release the workspace. This is not a guaranteed secure memory wipe.

Local preflight reads the original and exported bytes. When available, the browser computes the output SHA-256 locally to match the exported file to your checker run. Reports include findings and may contain excerpts. Optional PAC version, counts and typed notes are held in memory for that export and included in individual JSON reports and batch ZIPs. These fields are never sent to a checker, server or analytics service by the application. Save a local copy before processing again.

Saved PDFs, JSON reports, downloaded ZIPs and browser download history can retain filenames or project details. Cloud-synced directories, extensions, OS backup features and a separate PDF checker are outside this app’s control. Use a local folder and disable Acrobat cloud-based auto-tagging before the separate Adobe trial. The app preserves existing destinations and document properties. It is not a redaction or sanitization tool. Treat unexpected inputs as untrusted.

The app reads filenames locally to suggest a place and date. Review these fields before sharing a PDF. Suggested and edited titles stay in the tab until removal or closing. Applied titles become part of exported PDF metadata and, when selected, the table summaries. The local JSON change report also contains the title settings. Copy diagnostics excludes the title.

## How to verify

Open developer tools, clear the Network log, process an input and download a report. Inspect requests for static resources only. For a stronger check, open the standalone HTML with networking disabled, then import a test PDF. The optional browser test rejects requests outside the local build. Keep test PDFs and reports outside the source tree. Only generated synthetic fixtures belong in the repository.
