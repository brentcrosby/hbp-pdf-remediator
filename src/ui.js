import { GlobalWorkerOptions, getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import pdfWorker from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'
import { strToU8, zipSync } from 'fflate'
import { inspect, processPDF } from './engine.js'

GlobalWorkerOptions.workerSrc = pdfWorker
const byId = id => document.getElementById(id)
const el = (tag, text = '', className = '') => {
  const node = document.createElement(tag)
  node.textContent = text
  node.className = className
  return node
}
function icon(name) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  const use = document.createElementNS(node.namespaceURI, 'use')
  node.setAttribute('class', 'icon')
  node.setAttribute('aria-hidden', 'true')
  use.setAttribute('href', '#' + name)
  node.append(use)
  return node
}
const formats = { line: 'Line Item', lump: 'Lump Sum Backup', unknown: 'Unknown format' }
const modes = { repair: 'Repair existing tags', full: 'Full auto-tagging', strip: 'Strip tags' }
const suffix = { repair: 'repaired', full: 'fully-tagged', strip: 'stripped' }
const options = {
  running: 'Artifact repeated headers and footers',
  numbers: 'Artifact page numbers',
  decorative: 'Artifact decorative elements',
  headings: 'Correct headings',
  links: 'Repair link annotations',
  tables: 'Reconstruct tables',
  summaries: 'Add table summaries',
  order: 'Correct reading order',
  metadata: 'Update metadata and include PDF/UA-1 when eligible'
}

const queue = []
let selected = null
let busy = false
let reading = false
async function readFile(file) {
  if (file.size > 80 * 1024 * 1024) throw new Error('File exceeds the 80 MiB browser limit.')
  return new Uint8Array(await file.arrayBuffer())
}
const mode = () => document.querySelector('[name="mode"]:checked').value
const preferences = Object.fromEntries(Object.keys(options).map(k => [k, true]))
const getOptions = () => Object.fromEntries(Object.keys(options).map(k => [k, byId(k).checked]))
const formatNumber = n => Number.isFinite(n) ? n.toLocaleString('en-US') : '—'
const pages = count => formatNumber(count) + (count === 1 ? ' page' : ' pages')
const fileSize = bytes => bytes < 1048576 ? Math.max(1, Math.round(bytes / 1024)) + ' KB' : (bytes / 1048576).toFixed(1) + ' MB'
const message = error => error?.message || String(error)
function notice(text = '') {
  byId('notice').hidden = !text
  byId('notice').textContent = text
}

document.querySelectorAll('svg').forEach(svg => svg.setAttribute('aria-hidden', 'true'))
document.querySelectorAll('[data-open]').forEach(button => {
  button.onclick = () => byId(button.dataset.open).showModal()
})
document.querySelectorAll('.close').forEach(button => {
  button.onclick = () => button.closest('dialog').close()
})
for (const [key, label] of Object.entries(options)) {
  const row = el('label', label, 'option')
  const box = el('input')
  box.type = 'checkbox'
  box.checked = true
  box.id = key
  box.onchange = () => { preferences[key] = box.checked }
  row.append(box)
  byId('switches').append(row)
}
byId('settings').onchange = () => {
  byId('status').textContent = ''
  refresh()
}

// Leave detection of unsupported layouts to the engine. A template override
// is a hint, never permission to skip its structural checks.
function incompatible(entry) {
  if (!entry.info) return entry.error || 'Inspecting…'
  if (mode() === 'repair' && !entry.info.tagged) return 'Untagged. Auto-tag in Acrobat first or use Full auto-tagging.'
  if (mode() === 'full' && entry.info.tagged) return 'Already tagged. Use Repair or import a stripped copy.'
  return ''
}

function addRow(entry) {
  const row = el('li', '', 'queue-item')
  const select = el('button', '', 'file-control')
  const info = el('span', '', 'file-info')
  const detail = el('span', fileSize(entry.file.size), 'info')
  const state = el('span', '', 'file-state')
  const name = el('bdi', entry.file.name, 'name')
  info.append(name, detail, state)
  select.append(icon('file'), info)
  select.onclick = () => selectFile(entry)
  const remove = el('button', '', 'plain square')
  remove.setAttribute('aria-label', 'Remove ' + entry.file.name)
  remove.append(icon('cross'))
  remove.onclick = () => {
    if (busy || reading) return
    const i = queue.indexOf(entry)
    queue.splice(i, 1)
    row.remove()
    notice()
    byId('status').textContent = ''
    if (selected === entry) selectFile(queue[i] || queue.at(-1) || null)
    else refresh()
    const focusTarget = selected?.select || byId('browse')
    focusTarget.focus()
  }
  row.append(select, remove)
  byId('queue').append(row)
  Object.assign(entry, { select, detail, state, remove })
}

function refresh() {
  const count = queue.length
  byId('empty').hidden = !!count
  byId('loaded').hidden = byId('file-actions').hidden = !count
  byId('count').textContent = count
  byId('settings').disabled = busy
  for (const id of ['add', 'clear', 'browse', 'files']) byId(id).disabled = busy || reading
  let eligible = 0
  for (const entry of queue) {
    const reason = incompatible(entry)
    if (!reason) eligible++
    entry.select.setAttribute('aria-pressed', String(entry === selected))
    entry.remove.disabled = busy || reading
    if (entry.info) {
      const { tagged, tags, format, pages: pageCount } = entry.info
      const tagInfo = tagged ? formatNumber(tags) + ' existing tags' : 'Untagged'
      entry.detail.textContent = [formats[format] || formats.unknown, pages(pageCount), tagInfo, fileSize(entry.file.size)].join(' · ')
    }
    let output = ''
    if (entry.output) {
      const { mode, preflight, pdfUa1 } = entry.output.report
      const issues = preflight?.checks?.filter(c => c.status === 'issue').length
      const brief = issues == null ? 'Preflight incomplete' : mode === 'strip' ?
        'Untagged baseline' : formatNumber(issues) + ' local issue' + (issues === 1 ? '' : 's')
      const detail = mode === 'strip' ? brief :
        (pdfUa1.identified ? 'PDF/UA-1 ID included' : 'No PDF/UA-1 ID') + ' · ' + brief
      output = modes[mode] + ' · Output ready · ' + detail
    }
    entry.state.textContent = [entry.processing ? 'Processing…' : output, reason || entry.error].filter(Boolean).join(' · ')
    entry.state.classList.toggle('alert', Boolean(entry.error || (entry.info && reason)))
    entry.state.hidden = !entry.state.textContent
  }
  byId('process').disabled = busy || reading || !eligible
  byId('process').querySelector('span').textContent = busy ? 'Processing…' :
    'Process ' + (eligible ? eligible + ' ' : '') + (eligible === 1 ? 'PDF' : 'PDFs')
  byId('options').hidden = mode() === 'strip'
  byId('strip-message').hidden = mode() !== 'strip'
  byId('template').disabled = mode() === 'strip'
  const full = mode() === 'full'
  const limited = mode() === 'repair' && !preferences.tables
  for (const key of Object.keys(options)) {
    const disabled = limited && ['running', 'numbers', 'decorative', 'order'].includes(key)
    const required = full && key === 'tables'
    byId(key).checked = required || (!disabled && preferences[key])
    byId(key).disabled = required || disabled
  }
  const notes = []
  if (full) notes.push('Full auto-tagging requires table reconstruction.')
  if (limited) notes.push('Limited repair preserves the original tree and only addresses headings, table summaries, link descriptions and document settings. Layout and reading order stay unchanged.')
  if (!preferences.headings) notes.push('One H1 remains required even when other heading corrections are off.')
  byId('option-note').textContent = notes.join(' ')
  byId('option-note').hidden = !notes.length || mode() === 'strip'
  const enabled = Object.values(getOptions()).filter(Boolean).length
  const uaHint = byId('ua-hint')
  uaHint.hidden = mode() === 'strip'
  uaHint.textContent = enabled === Object.keys(options).length ?
    'PDF/UA-1 identification is automatic for eligible files. Verify each result before use.' :
    'PDF/UA-1 identification is off while any remediation option is disabled.'
  byId('option-count').textContent = enabled + ' of ' + Object.keys(options).length + ' on'
  byId('eligibility').hidden = !count || count === eligible || reading || busy
  byId('eligibility').textContent = eligible ? (count - eligible) + ' incompatible or unreadable file(s) will be skipped.' :
    'No compatible files. Review the notes under each filename.'
  byId('batch').hidden = queue.filter(entry => entry.output).length < 2
  byId('batch').disabled = busy || reading
  byId('results-tab').disabled = !selected?.output && !selected?.error
}

// Read sequentially to bound peak memory. Keep the original File reference,
// never overwrite it, and give PDF.js a separate ArrayBuffer for rendering.
async function importFiles(files) {
  if (busy || reading) return
  const accepted = [...files].filter(file => /\.pdf$/i.test(file.name) || file.type === 'application/pdf')
  notice(accepted.length < files.length ? 'Only PDF files can be imported. Other files were skipped.' : '')
  if (!accepted.length) return
  reading = true
  const entries = accepted.map(file => ({ file }))
  queue.push(...entries)
  entries.forEach(addRow)
  selectFile(entries[0])
  entries[0].select.focus({ preventScroll: true })
  byId('queue').scrollTop = entries[0].select.offsetTop - queue[0].select.offsetTop
  for (const [index, entry] of entries.entries()) {
    byId('status').textContent = 'Inspecting file ' + (index + 1) + ' of ' + entries.length + '…'
    try {
      entry.info = await inspect(await readFile(entry.file))
    } catch (error) {
      entry.error = message(error)
    }
    refresh()
  }
  reading = false
  byId('status').textContent = ''
  refresh()
  if (selected?.error) setTab('results')
}

byId('add').onclick = byId('browse').onclick = () => byId('files').click()
byId('files').onchange = event => {
  const files = [...event.target.files]
  event.target.value = ''
  importFiles(files)
}
byId('clear').onclick = () => {
  queue.length = 0
  byId('queue').replaceChildren()
  byId('status').textContent = ''
  notice()
  selectFile(null)
  byId('browse').focus()
}
let dragDepth = 0
const fileDrag = event => [...event.dataTransfer.types].includes('Files')
window.addEventListener('dragenter', event => {
  if (!fileDrag(event)) return
  event.preventDefault()
  dragDepth++
  if (!busy && !reading) byId('documents').classList.add('over')
})
window.addEventListener('dragover', event => {
  if (!fileDrag(event)) return
  event.preventDefault()
  event.dataTransfer.dropEffect = busy || reading ? 'none' : 'copy'
})
window.addEventListener('dragleave', event => {
  if (fileDrag(event) && --dragDepth <= 0) {
    dragDepth = 0
    byId('documents').classList.remove('over')
  }
})
window.addEventListener('drop', event => {
  event.preventDefault()
  dragDepth = 0
  byId('documents').classList.remove('over')
  if (!document.querySelector('dialog[open]')) importFiles([...event.dataTransfer.files])
})

// One active PDF.js document. Ignore stale completions after switching files.
let loadingTask, preview, rendering
let version = 0, pageNo = 1, zoomed = false
function selectFile(entry) {
  selected = entry
  version++
  rendering?.cancel()
  loadingTask?.destroy().catch(() => {})
  loadingTask = preview = rendering = null
  pageNo = 1
  zoomed = false
  byId('canvas').width = 0
  byId('canvas').classList.remove('zoom')
  byId('zoom').setAttribute('aria-pressed', 'false')
  refresh()
  setTab(entry?.output || entry?.error ? 'results' : 'preview')
}

function setTab(tab) {
  const results = tab === 'results'
  byId('viewer').hidden = results
  byId('results').hidden = !results
  byId('preview-tab').setAttribute('aria-pressed', String(!results))
  byId('results-tab').setAttribute('aria-pressed', String(results))
  byId('results').replaceChildren()
  if (results) showResults(selected)
  else if (selected && !preview) loadPreview(selected, ++version)
}
byId('preview-tab').onclick = () => { if (byId('viewer').hidden) setTab('preview') }
byId('results-tab').onclick = () => setTab('results')

function previewMessage(text) {
  byId('canvas').hidden = Boolean(text)
  byId('preview-message').hidden = !text
  byId('preview-message').textContent = text
  byId('previous').disabled = Boolean(text) || pageNo < 2
  byId('next-page').disabled = Boolean(text) || pageNo >= preview?.numPages
  byId('zoom').disabled = Boolean(text)
  byId('page').textContent = preview ? 'Page ' + pageNo + ' of ' + preview.numPages : ''
}
async function loadPreview(entry, id) {
  previewMessage('Opening preview…')
  try {
    const data = await readFile(entry.file)
    if (id !== version) return
    loadingTask = getDocument({
      data, enableXfa: false, isEvalSupported: false, useWasm: false, useWorkerFetch: false,
      // PDF.js loads the local JS decoder for scanned JBIG2 report pages.
      wasmUrl: new URL('./decoders/', document.baseURI).href,
      useSystemFonts: true, disableAutoFetch: true
    })
    const doc = await loadingTask.promise
    if (id !== version) return
    preview = doc
    await render()
  } catch (error) {
    if (id === version) previewMessage('Preview unavailable. ' + message(error))
  }
}
async function render() {
  if (!preview) return
  const id = ++version
  rendering?.cancel()
  previewMessage('Rendering page…')
  try {
    const page = await preview.getPage(pageNo)
    if (id !== version) return
    const size = page.getViewport({ scale: 1 })
    const scale = Math.min(2200 / size.width, 2600 / size.height)
    const viewport = page.getViewport({ scale })
    const canvas = byId('canvas')
    canvas.width = Math.ceil(viewport.width)
    canvas.height = Math.ceil(viewport.height)
    canvas.setAttribute('aria-label', 'Visual preview of original PDF, page ' + pageNo + ' of ' + preview.numPages)
    rendering = page.render({ canvas, viewport })
    await rendering.promise
    if (id !== version) return
    previewMessage('')
    byId('canvas-wrap').scrollTo(0, 0)
    page.cleanup()
  } catch (error) {
    if (id === version) previewMessage('Page preview unavailable. ' + message(error))
  }
}
byId('previous').onclick = () => { pageNo--; render() }
byId('next-page').onclick = () => { pageNo++; render() }
byId('zoom').onclick = () => {
  zoomed = !zoomed
  byId('canvas').classList.toggle('zoom', zoomed)
  byId('zoom').setAttribute('aria-pressed', String(zoomed))
  byId('canvas-wrap').scrollTo(0, 0)
}

// Output stays in memory. All downloads use object URLs and explicit user actions.
function download(data, name, type) {
  const url = URL.createObjectURL(new Blob([data], { type }))
  const anchor = el('a')
  anchor.download = name
  anchor.href = url
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60000)
}
function stem(entry) {
  const name = entry.file.name.replace(/\.pdf$/i, '').replace(/[\\/:*?"<>|\x00-\x1f\u202a-\u202e\u2066-\u2069]/g, '_')
  return (name.slice(0, 140) || 'report') + '-' + suffix[entry.output.report.mode]
}
const reportData = entry => strToU8(JSON.stringify(entry.output.report, null, 2))
byId('batch').onclick = () => {
  try {
    const files = Object.create(null)
    queue.filter(entry => entry.output).forEach((entry, i) => {
      const name = String(i + 1).padStart(2, '0') + '-' + stem(entry)
      files[name + '.pdf'] = entry.output.bytes
      files[name + '-report.json'] = reportData(entry)
    })
    download(zipSync(files, { level: 0 }), 'hbp-outputs-and-reports.zip', 'application/zip')
  } catch (error) {
    notice('Could not create the ZIP. Download files individually. ' + message(error))
  }
}
const checkNames = {
  issue: 'Issue', review: 'Caution', untested: 'Untested', manual: 'Manual check',
  clear: 'No issue detected', na: 'Not applicable'
}
function expandable(id, title) {
  const details = el('details')
  details.id = id
  const summary = el('summary', title)
  summary.append(icon('down'))
  details.append(summary)
  return details
}
function preflightView(report) {
  const panel = el('section', '', 'pf-panel')
  panel.id = 'preflight'
  const heading = el('h4', 'Local preflight')
  heading.id = 'preflight-heading'
  panel.setAttribute('aria-labelledby', heading.id)
  panel.append(heading)
  const checks = report.preflight?.checks
  if (!checks?.length) {
    panel.append(el('p', 'Preflight incomplete. ' + (report.preflightError || 'No report available.'), 'alert'),
      el('p', 'Check this export manually in Acrobat and PAC 3 before use.'))
    return panel
  }
  const counts = el('div', '', 'pf-metrics')
  for (const [key, label] of Object.entries({ issue: 'Issues', review: 'Cautions', untested: 'Untested', manual: 'Manual checks' })) {
    const n = checks.filter(c => c.status === key).length
    const metric = el('div', '', 'pf-metric ' + (n ? 'pf-' + key : ''))
    metric.append(el('strong', formatNumber(n)), ' ' + label)
    counts.append(metric)
  }
  panel.append(counts)
  const before = report.preflightBefore?.checks
  if (before?.length) {
    const changes = el('p', '', 'pf-comparison')
    changes.id = 'pf-comparison'
    const pair = key => [before, checks].map(set => formatNumber(set.filter(c => c.status === key).length)).join(' → ')
    changes.append(el('strong', 'Input → export'), ' · Issues ' + pair('issue') + ' · Cautions ' + pair('review'))
    panel.append(changes)
  }
  panel.append(el('p', 'Each check counts once, even with multiple findings. This app does not run PAC 3 or Acrobat.'))
  if (report.mode === 'strip') {
    panel.append(el('p', 'Missing tags are expected in this intentionally untagged baseline.', 'alert'))
  }
  const detail = expandable('preflight-details', 'Local check details')
  const controls = el('div', '', 'pf-tools')
  const label = el('label', 'Show')
  const filter = el('select')
  filter.id = label.htmlFor = 'preflight-filter'
  const groups = el('div')
  groups.id = 'preflight-groups'
  filter.setAttribute('aria-controls', groups.id)
  const match = el('span')
  match.setAttribute('role', 'status')
  for (const [value, title] of Object.entries({
    findings: 'Issues and cautions', all: 'All checks', issue: 'Issues', review: 'Cautions',
    untested: 'Untested', manual: 'Manual checks', clear: 'No issue detected', na: 'Not applicable'
  })) filter.append(new Option(title, value))
  if (!checks.some(c => c.status === 'issue' || c.status === 'review')) filter.value = 'all'
  controls.append(label, filter, match)
  detail.append(controls, groups)
  function renderChecks() {
    groups.replaceChildren()
    const scope = filter.value
    const byGroup = new Map()
    const visible = checks.filter(c => scope === 'all' || c.status === scope ||
      (scope === 'findings' && ['issue', 'review'].includes(c.status)))
    match.textContent = visible.length + ' of ' + checks.length + ' checks'
    if (!visible.length) groups.append(el('p', 'No checks match this filter.'))
    for (const c of visible) {
      if (!byGroup.has(c.group)) byGroup.set(c.group, [])
      byGroup.get(c.group).push(c)
    }
    for (const [category, items] of byGroup) {
      const g = expandable('pf-group-' + groups.childElementCount, category)
      g.open = scope !== 'all' || items.some(c => c.status === 'issue')
      g.firstChild.insertBefore(el('span', formatNumber(items.length), 'pf-group-count'), g.firstChild.lastChild)
      for (const c of items) {
        const item = el('div', '', 'pf-check')
        item.dataset.status = c.status
        const title = el('strong', c.label)
        const badge = el('span', checkNames[c.status] || 'Unclassified', 'pf-label pf-' + c.status)
        title.prepend(badge, ' ')
        const hits = c.count ? ' · ' + formatNumber(c.count) + (c.count === 1 ? ' occurrence' : ' occurrences') : ''
        item.append(title, el('p', c.basis + ' · ' + c.id + hits, 'pf-source'))
        if (c.note) item.append(el('p', c.note))
        if (c.examples?.length) {
          const list = el('ul')
          for (const example of c.examples) list.append(el('li', example))
          item.append(list)
          if (c.examples.length < c.count) item.append(el('p', 'Selected examples shown.', 'pf-source'))
        }
        g.append(item)
      }
      groups.append(g)
    }
  }
  filter.onchange = renderChecks
  renderChecks()
  panel.append(detail)
  return panel
}

// User observations stay beside the scan, never in its checks or its counts.
// The object is owned by this export. Reprocessing creates a new, blank record.
function pacReview(report) {
  const box = expandable('pac-review', 'Record PAC 3 results')
  box.append(el('p', 'Optional. Run PAC 3 on this exact PDF. Copy its summary counts and expanded findings here. Compare causes and page locations, since PAC and the local checker count findings differently.'))
  if (report.sha256) box.append(el('p', 'Output SHA-256 ' + report.sha256, 'pf-hash'))
  const controls = el('div', '', 'pac-fields')
  const fields = {}
  for (const [key, title] of Object.entries({
    version: 'PAC 3 version', failures: 'Failures', warnings: 'Warnings',
    notes: 'Expanded findings, pages and manual fixes'
  })) {
    const label = el('label', title)
    const field = el(key === 'notes' ? 'textarea' : 'input')
    field.id = label.htmlFor = 'pac-' + key
    field.autocomplete = 'off'
    field.spellcheck = false
    field.value = report.pac3Review?.[key] ?? ''
    if (key === 'notes') {
      field.rows = 4
      label.className = 'pac-wide'
    } else if (key !== 'version') {
      field.inputMode = 'numeric'
      field.maxLength = 12
      field.pattern = '[0-9]*'
    }
    field.setAttribute('aria-describedby', 'pac-hint')
    field.oninput = update
    fields[key] = field
    label.append(field)
    controls.append(label)
  }
  const hint = el('p', 'User-entered observations are included in the next JSON or ZIP download. Save it before reprocessing, removing this file or closing the tab.')
  hint.id = 'pac-hint'
  const feedback = el('p', '', 'pac-feedback')
  feedback.setAttribute('role', 'status')
  function update() {
    const record = { source: 'user-entered', sha256: report.sha256 || null }
    let invalid = false
    for (const [key, field] of Object.entries(fields)) {
      const numeric = field.inputMode === 'numeric'
      const valid = !numeric || /^[0-9]*$/.test(field.value)
      field.setAttribute('aria-invalid', String(!valid))
      invalid ||= !valid
      record[key] = numeric ? (valid && field.value ? Number(field.value) : null) : field.value.trim()
    }
    const entered = record.version || record.notes || record.failures != null || record.warnings != null
    if (entered) report.pac3Review = record
    else delete report.pac3Review
    feedback.classList.toggle('alert', invalid)
    const msg = invalid ? 'Enter whole numbers for counts. Invalid counts are omitted from downloads.' :
      entered ? 'Observations added to this report in memory.' : ''
    if (feedback.textContent !== msg) feedback.textContent = msg
  }
  box.append(controls, hint, feedback)
  update()
  return box
}

function showResults(entry) {
  const results = byId('results')
  if (entry.error) {
    results.append(el('h3', 'No output created'), el('p', entry.error, 'alert'),
      el('p', 'The original is unchanged. Review the file and selected settings before trying again.', 'verification'))
    return
  }
  if (!entry.output) return
  const { bytes, report } = entry.output
  const time = Number.isFinite(report.timeMs) ? ' · ' + (report.timeMs / 1000).toFixed(2) + ' s' : ''
  results.append(el('h3', report.limited ? 'Limited repair' : modes[report.mode]), el('p', pages(report.pages) + ' · ' + fileSize(bytes.length) + time))
  const actions = el('div', '', 'group')
  const pdf = el('button', 'Download PDF', 'button primary')
  pdf.prepend(icon('download'))
  pdf.onclick = () => download(bytes, stem(entry) + '.pdf', 'application/pdf')
  const json = el('button', 'Report (.json)', 'button')
  json.prepend(icon('download'))
  json.onclick = () => download(reportData(entry), stem(entry) + '-report.json', 'application/json')
  actions.append(pdf, json)
  const { identified, reason, status } = report.pdfUa1
  const ua = el('div', '', 'ua-status')
  ua.id = 'ua-result'
  ua.dataset.status = status
  const summary = identified ? 'PDF/UA-1 identifier included' :
    status === 'withheld' ? 'PDF/UA-1 identifier withheld' :
      status === 'stripped' ? 'Untagged test copy' : 'PDF/UA-1 identification off'
  ua.append(el('strong', summary), el('p', reason))
  results.append(ua, actions, preflightView(report), pacReview(report), el('h4', 'Changes to this copy'))
  const stats = el('dl')
  const labels = report.mode === 'strip' ? { existingTags: 'Existing tags', outputTags: 'Output tags' } : {
    existingTags: 'Existing tags analyzed', outputTags: 'Output tags', reusedTags: 'Tags reused',
    retypedTags: 'Tags retyped', retainedMCIDs: 'MCIDs retained',
    headingChanges: 'Heading changes', h1: 'H1 count', artifacts: 'Artifacts created',
    tables: 'Tables reconstructed', emptyCells: 'Empty cells added', scopes: 'Header scopes set',
    summaries: 'Summaries added', links: report.limited ? 'Link descriptions set' : 'Annotations linked'
  }
  if (report.mode === 'repair') {
    labels.existingTables = 'Original tables'
    labels.unassociatedInputRuns = 'Input text runs outside tags'
  }
  if (report.staleAttributesRemoved) labels.staleAttributesRemoved = 'Stale attributes removed'
  if (report.tagsWithAttributeRepairs) labels.tagsWithAttributeRepairs = 'Tags with attribute repairs'
  for (const [key, label] of Object.entries(labels)) {
    const row = el('div')
    row.append(el('dt', label), el('dd', formatNumber(report[key])))
    stats.append(row)
  }
  results.append(stats)
  for (const [title, items] of [['Warnings and unresolved issues', report.warnings], ['Manual review', report.manual]]) {
    if (!items?.length) continue
    const list = el('ul')
    for (const item of items) list.append(el('li', item))
    results.append(el('h4', title), list)
  }
  results.append(el('p', report.mode === 'strip' ?
    'Testing baseline only. Verify the visible pages and absence of tags before using this copy.' :
    'Acrobat and PAC 3 checks have not been run by this app. Verify structure, reading order, financial values and visual appearance before use.', 'verification'))
}

byId('process').onclick = async () => {
  if (busy || reading) return
  const targets = queue.filter(entry => !incompatible(entry))
  if (!targets.length) return
  const settings = { mode: mode(), template: mode() === 'strip' ? 'auto' : byId('template').value, ...getOptions() }
  busy = true
  notice()
  for (const entry of targets) {
    entry.error = ''
    entry.output = null
  }
  if (targets.includes(selected)) setTab('preview')
  refresh()
  const progress = byId('progress')
  progress.hidden = false
  for (const [index, entry] of targets.entries()) {
    entry.processing = true
    refresh()
    const update = (fraction, label) => {
      progress.value = (index + Math.max(0, Math.min(1, Number(fraction) || 0))) / targets.length
      byId('status').textContent = 'File ' + (index + 1) + ' of ' + targets.length + ' · ' + (label || 'Processing…')
    }
    update(0, 'Opening…')
    try {
      entry.output = await processPDF(await readFile(entry.file), { ...settings }, update)
    } catch (error) {
      entry.error = message(error)
    }
    entry.processing = false
    refresh()
    if (selected === entry) setTab('results')
  }
  progress.hidden = true
  busy = false
  const saved = targets.filter(entry => entry.output).length
  byId('status').textContent = saved + ' of ' + targets.length + ' outputs ready.' +
    (saved < targets.length ? ' See file details for errors.' : ' Review results before use.')
  if (!targets.includes(selected)) selectFile(targets[0])
  refresh()
  if (!byId('results').hidden && !document.querySelector('dialog[open]')) byId('results-tab').focus()
}
refresh()
