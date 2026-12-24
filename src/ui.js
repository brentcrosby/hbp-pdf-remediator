import { titleParts, formatTitle, validDate } from './titles.js'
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
const formats = { line: 'Line Item', lump: 'Lump Sum Backup', item: 'Lump Sum Item', unknown: 'Unknown format' }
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
const routeMode = (entry, choice) => choice === 'auto' ? (entry.info.tagged ? 'repair' : 'full') : choice
let preferredTemplate = 'auto'
byId('template').onchange = event => { preferredTemplate = event.target.value }
const autoGlyphs = byId('auto-glyphs')
autoGlyphs.onchange = () => {
  for (const entry of queue) entry.removals = null
}
const strictTotals = byId('strict-totals')
const zipReports = byId('zip-reports')
strictTotals.checked = zipReports.checked = false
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
  if (key === 'tables') {
    row.id = 'tables-control'
    const fixed = el('p', label, 'option')
    fixed.id = 'tables-full'
    fixed.append(el('span', 'Always on', 'badge'))
    row.after(fixed)
  }
}
byId('settings').onchange = () => {
  byId('status').textContent = ''
  refresh()
}

// Leave detection of unsupported layouts to the engine. A template override
// is a hint, never permission to skip its structural checks.
function incompatible(entry, choice) {
  if (!entry.info) return entry.error || 'Inspecting…'
  if (choice === 'auto' && entry.info.format === 'unknown') return 'Format not recognized. Check the cover before choosing a template manually.'
  if (choice === 'repair' && !entry.info.tagged) return 'Untagged. Use Auto or Full auto-tagging, or tag in Acrobat first.'
  if (choice === 'full' && entry.info.tagged) return 'Already tagged. Use Auto or Repair, or import a stripped copy.'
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

// Only the worker's technical summary and fixed categories can be copied.
// Never include the filename, preview, export report or raw error messages.
function failureCategory(error) {
  if (!error) return ''
  if (/hidden.*layer/i.test(error)) return 'Hidden or conditional layer'
  if (/layer|optional content|OCProperties/i.test(error)) return 'Layer'
  if (/portfolio/i.test(error)) return 'Portfolio'
  if (/attachment|embedded file|associated file/i.test(error)) return 'Attachment'
  if (/signed|signature|active PDF action|interactive form/i.test(error)) return 'Signature, action or form'
  if (/font|glyph|encoding|unicode|\bCID\b|two-byte/i.test(error)) return 'Font or encoding'
  if (/limit|memory|minutes/i.test(error)) return 'Processing limit'
  if (/template|report format/i.test(error)) return 'Template'
  if (/layout|landscape|column|\brows?\b|header|fiscal|funding|phase|amount|table/i.test(error)) return 'Layout'
  if (/annotation|link/i.test(error)) return 'Annotation or link'
  if (/structur|tag|marked[- ]content|MCID/i.test(error)) return 'Structure'
  if (/encrypt|password/i.test(error)) return 'Protected file'
  return 'Other PDF error'
}
let diagnosticLines, diagnosticSource, diagnosticFailure
function refreshDiagnostics() {
  const lines = selected?.info?.diagnostics
  const failure = failureCategory(selected?.error)
  if (diagnosticSource === selected && diagnosticFailure === failure && (diagnosticLines?.length || !lines)) return
  diagnosticSource = selected
  diagnosticFailure = failure
  diagnosticLines = [...(lines || [])]
  if (failure) diagnosticLines.push('Failure category · ' + failure)
  const panel = byId('diagnostics')
  panel.hidden = !diagnosticLines.length
  panel.open = false
  byId('diagnostic-text').textContent = diagnosticLines.join('\n')
  byId('copy-feedback').textContent = ''
}
byId('copy-diagnostics').onclick = async () => {
  const lines = diagnosticLines
  if (!lines?.length) return
  const feedback = byId('copy-feedback')
  try {
    await navigator.clipboard.writeText(lines.join('\n'))
    if (lines === diagnosticLines) feedback.textContent = 'Diagnostics copied.'
  } catch {
    if (lines !== diagnosticLines) return
    const text = byId('diagnostic-text')
    text.focus()
    window.getSelection()?.selectAllChildren(text)
    feedback.textContent = 'Use Ctrl+C or Command+C to copy the selected text.'
  }
}

const titleInput = byId('pdf-title')
const titleSummaries = byId('title-summaries')
const partFields = {city:byId('title-city'), type:byId('title-type'), date:byId('title-date')}
function fillTitle(entry) {
  byId('share-status').textContent = ''
  titleInput.value = entry?.title || ''
  titleSummaries.checked = entry?.summaryStyle !== 'automatic'
  for (const [key,field] of Object.entries(partFields)) field.value = entry?.parts?.[key] || ''
}
function suggestTitle(entry) {
  const format = entry.info.format
  entry.parts = titleParts(entry.file.name, formats[format] && format !== 'unknown' ? formats[format] : '')
  entry.title = formatTitle(entry.parts)
  if (entry === selected) fillTitle(entry)
}
byId('reset-title').onclick = () => {
  if (!selected?.info || busy) return
  suggestTitle(selected)
  updateTitle()
}
for (const [key,field] of Object.entries(partFields)) {
  field.oninput = () => {
    if (!selected?.parts || busy) return
    selected.parts[key] = field.value
    titleInput.value = formatTitle(selected.parts)
    updateTitle()
  }
}
byId('share-title').onclick = () => {
  const city = partFields.city.value.trim()
  const date = partFields.date.value
  if (busy || reading || !city || !validDate(date)) return
  let count = 0
  for (const entry of queue) {
    if (!entry.parts?.type.trim()) continue
    entry.parts = { ...entry.parts, city, date }
    entry.title = formatTitle(entry.parts)
    count++
  }
  fillTitle(selected)
  updateTitle()
  const skipped = queue.length - count
  byId('share-status').textContent = 'Updated ' + count + ' titles for ' + city + ' · ' + date +
    (skipped ? '. Skipped ' + skipped + ' without a report type.' : '')
}
function titleSettings(entry) {
  return { customTitle: entry.title?.trim() || '', summaryStyle: entry.summaryStyle || 'title' }
}
function titleChanged(entry) {
  if (!entry.output || entry.output.report.mode === 'strip') return false
  const opts = entry.output.report.options
  const {customTitle, summaryStyle} = titleSettings(entry)
  return opts.metadata && (customTitle !== opts.customTitle ||
    (customTitle && opts.summaries && summaryStyle !== opts.summaryStyle))
}
function showTitleSettings() {
  const active = preferences.metadata
  byId('title-editor').hidden = !selected || mode() === 'strip'
  titleInput.disabled = busy || !active || !selected?.info
  for (const field of Object.values(partFields)) field.disabled = titleInput.disabled
  byId('reset-title').disabled = titleInput.disabled
  byId('batch-title').hidden = queue.length < 2
  byId('share-title').disabled = titleInput.disabled || reading ||
    !partFields.city.value.trim() || !validDate(partFields.date.value)
  titleSummaries.disabled = busy
  byId('title-file').textContent = selected?.file.name || ''
  byId('summary-choice').hidden = !active || !preferences.summaries || !titleInput.value.trim()
  const incomplete = selected?.parts && !formatTitle(selected.parts) && !titleInput.value.trim()
  byId('title-help').textContent = !active ? 'Enable Update metadata in Remediation options to set a title.' :
    incomplete ? 'Check the place, report type and date or enter a final title. A blank title uses the usual PDF settings.' :
      'Sets the description and keywords too. Editing a part rebuilds the title without changing the template.'
  byId('title-change').hidden = !selected || !titleChanged(selected)
}
titleInput.oninput = titleSummaries.onchange = updateTitle
function updateTitle() {
  if (!selected || busy) return
  byId('share-status').textContent = ''
  selected.title = titleInput.value
  selected.summaryStyle = titleSummaries.checked ? 'title' : 'automatic'
  refresh()
  if (selected.output && !byId('results').hidden) setTab('results')
}

function refresh() {
  showTitleSettings()
  refreshDiagnostics()
  const count = queue.length
  const choice = mode()
  byId('empty').hidden = !!count
  byId('loaded').hidden = byId('file-actions').hidden = !count
  byId('count').textContent = count
  byId('settings').disabled = busy
  for (const id of ['add', 'add-folder', 'clear', 'browse', 'browse-folder', 'files', 'folders']) byId(id).disabled = busy || reading
  let eligible = 0
  for (const entry of queue) {
    const reason = incompatible(entry, choice)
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
      const onlyIdentifier = issues === 1 && preflight.checks.some(c => c.id === 'ua-id' && c.status === 'issue')
      const brief = issues == null ? 'Preflight incomplete' : mode === 'strip' ?
        'Untagged baseline' : formatNumber(issues) + ' local issue' + (issues === 1 ? '' : 's')
      const detail = mode === 'strip' ? brief :
        (pdfUa1.identified ? 'PDF/UA-1 ID included' : 'No PDF/UA-1 ID') + ' · ' + brief
      output = modes[mode] + ' · Output ready · ' + detail + (entry.output.glyphs?.length ? ' · ' + entry.output.report.deletedGlyphs.length + '/' + entry.output.glyphs.length + ' glyphs removed' : '')
    }
    if (titleChanged(entry)) output = 'Title settings changed · Process again'
    else if (!output && !reason && entry.parts && choice !== 'strip' && preferences.metadata) {
      output = entry.title?.trim() ? 'Title · ' + entry.title.trim() : 'No title override'
    }
    const route = !reason && choice === 'auto' ? 'Auto → ' + modes[routeMode(entry, choice)] : ''
    entry.state.textContent = [entry.processing ? 'Processing…' : entry.output ? output : [route, output].filter(Boolean).join(' · '), reason || entry.error].filter(Boolean).join(' · ')
    entry.state.classList.toggle('alert', Boolean(entry.error || (entry.info && reason)))
    entry.state.hidden = !entry.state.textContent
  }
  byId('process').disabled = busy || reading || !eligible
  byId('process').querySelector('span').textContent = busy ? 'Processing…' :
    'Process ' + (eligible ? eligible + ' ' : '') + (eligible === 1 ? 'PDF' : 'PDFs')
  byId('options').hidden = mode() === 'strip'
  byId('strip-message').hidden = mode() !== 'strip'
  byId('template').disabled = choice === 'strip' || choice === 'auto'
  byId('template').value = byId('template').disabled ? 'auto' : preferredTemplate
  const full = choice === 'full' || choice === 'auto'
  const limited = mode() === 'repair' && !preferences.tables
  // Full and mixed batches always build grids. Keep Repair's preference.
  byId('tables-control').hidden = full
  byId('tables-full').hidden = !full
  for (const key of Object.keys(options)) {
    const disabled = limited && ['running', 'numbers', 'decorative', 'order'].includes(key)
    const required = full && key === 'tables'
    byId(key).checked = required || (!disabled && preferences[key])
    byId(key).disabled = disabled
  }
  const notes = []
  if (limited) notes.push('Limited repair keeps the existing tag tree. Turn on Reconstruct tables to repair grids, mark artifacts and correct reading order.')
  if (!preferences.headings) notes.push('One H1 remains required even when other heading corrections are off.')
  byId('option-note').textContent = notes.join(' ')
  byId('option-note').hidden = !notes.length || mode() === 'strip'
  const enabled = Object.values(getOptions()).filter(Boolean).length
  const uaHint = byId('ua-hint')
  byId('glyph-option').hidden = limited || mode() === 'strip'
  byId('glyph-note').textContent = autoGlyphs.checked ?
    'Edits the copy only. Review or restore characters in Results.' :
    'Keeps flagged characters for manual review in Results.'
  byId('totals-option').hidden = uaHint.hidden = mode() === 'strip'
  uaHint.textContent = enabled === Object.keys(options).length ?
    'PDF/UA-1 identification is automatic for eligible files. Verify each result before use.' :
    'PDF/UA-1 identification is off while any remediation option is disabled.'
  if (queue.some(e => e.inBatch && e.output?.report.mode !== 'strip' &&
      (e.output?.report.options.totalsPolicy === 'block') !== strictTotals.checked))
    uaHint.textContent += ' Process again to apply the changed totals setting.'
  byId('option-count').textContent = enabled + ' of ' + Object.keys(options).length + ' on'
  byId('eligibility').hidden = !count || count === eligible || reading || busy
  byId('eligibility').textContent = eligible ? (count - eligible) + ' incompatible or unreadable file(s) will be skipped.' :
    'No compatible files. Review the notes under each filename.'
  byId('batch').hidden = !queue.some(entry => entry.inBatch)
  byId('batch').disabled = busy || reading || queue.some(entry => entry.inBatch && titleChanged(entry))
  byId('results-tab').disabled = !selected?.output && !selected?.error
}

// A dropped folder can span multiple batches of directory entries. Read until
// an empty batch, including subfolders, without collecting any folder paths.
async function expandFolders(folders, files) {
  let failed = 0
  for (const entry of folders) {
    try {
      if (entry.isFile) {
        files.push(await new Promise((resolve, reject) => entry.file(resolve, reject)))
      } else if (entry.isDirectory) {
        const reader = entry.createReader()
        while (true) {
          const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject))
          if (!batch.length) break
          for (const child of batch) folders.push(child)
        }
      }
    } catch {
      failed++
    }
  }
  return failed
}

// Read sequentially to bound peak memory. Keep the original File reference,
// never overwrite it, and give PDF.js a separate ArrayBuffer for rendering.
async function importFiles(files, folders = []) {
  if (busy || reading) return
  reading = true
  if (folders.length) {
    byId('status').textContent = 'Finding PDFs in folders…'
    refresh()
  }
  const failed = await expandFolders(folders, files)
  const accepted = [...files].filter(file => /\.pdf$/i.test(file.name) || file.type === 'application/pdf')
  const skipped = files.length - accepted.length
  const notes = []
  if (!accepted.length) notes.push('No PDFs found. Try Choose folder or select PDF files directly.')
  if (skipped) notes.push('Skipped ' + skipped + ' non-PDF file' + (skipped === 1 ? '.' : 's.'))
  if (failed) notes.push('Some files or folders could not be opened. Check local permissions.')
  notice(notes.join(' '))
  if (!accepted.length) {
    reading = false
    byId('status').textContent = ''
    refresh()
    return
  }
  const entries = accepted.map(file => ({ file, removals: null }))
  for (const entry of entries) queue.push(entry)
  entries.forEach(addRow)
  selectFile(entries[0])
  entries[0].select.focus({ preventScroll: true })
  byId('queue').scrollTop = entries[0].select.offsetTop - queue[0].select.offsetTop
  for (const [index, entry] of entries.entries()) {
    byId('status').textContent = 'Inspecting file ' + (index + 1) + ' of ' + entries.length + '…'
    try {
      entry.info = await inspect(await readFile(entry.file))
      suggestTitle(entry)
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
byId('add-folder').onclick = byId('browse-folder').onclick = () => byId('folders').click()
byId('folders').onchange = byId('files').onchange = event => {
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
  if (busy || reading || document.querySelector('dialog[open]')) return
  // DataTransfer is protected after this event. Capture handles synchronously
  // and retain plain file drops when a browser lacks directory support.
  const files = [], folders = []
  for (const item of event.dataTransfer.items || []) {
    if (item.kind !== 'file') continue
    const entry = item.webkitGetAsEntry?.()
    if (entry?.isDirectory) folders.push(entry)
    else {
      const file = item.getAsFile()
      if (file) files.push(file)
    }
  }
  if (!files.length && !folders.length) files.push(...event.dataTransfer.files)
  importFiles(files, folders)
})

// One active PDF.js document. Ignore stale completions after switching files.
let loadingTask, preview, rendering
let version = 0, pageNo = 1, zoomed = false
function selectFile(entry) {
  selected = entry
  fillTitle(entry)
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
const rename = byId('rename')
const titleName = byId('title-name')
titleName.checked = rename.checked = false
titleName.onchange = rename.onchange = () => {
  byId('name-note').textContent = [
    titleName.checked ? 'Uses the applied PDF title or the original name if no title was applied.' : '',
    rename.checked ? 'Adds -repaired, -fully-tagged or -stripped.' : ''
  ].filter(Boolean).join(' ') || 'Original names are kept. Save copies in a separate folder.'
}
function pdfName(entry) {
  const {mode, options} = entry.output.report
  const title = titleName.checked && mode !== 'strip' && options.metadata && options.customTitle
  if (!title && !rename.checked) return entry.file.name
  return stem(title || entry.file.name) + (rename.checked ? '-' + suffix[mode] : '') + '.pdf'
}
function reportName(file) {
  return file.replace(/\.pdf$/i, '') + '-report.json'
}
function stem(value, fallback = 'report') {
  const clean = value.replace(/\.pdf$/i, '')
    .replace(/[\\/:*?"<>|\x00-\x1f\u202a-\u202e\u2066-\u2069]/g, '_')
    .replace(/^[. ]+/, '').replace(/^(con|nul|prn|aux|com\d|lpt\d)\./i, '_$&')
  // Leave room in a 255-byte filename for the ZIP index, suffix and extension.
  let name = '', bytes = 0
  for (const char of clean) {
    bytes += strToU8(char).length
    if (bytes > 210) break
    name += char
  }
  return name.trim().replace(/[. ]+$/, '').replace(/^(con|nul|prn|aux|com\d|lpt\d)$/i, '_$&') || fallback
}
const reportData = entry => strToU8(JSON.stringify(entry.output.report, null, 2))
byId('batch').onclick = () => {
  try {
    const files = Object.create(null)
    const entries = queue.filter(entry => entry.inBatch)
    const names = entries.map(entry => pdfName(entry).replace(/[\\/\x00-\x1f]/g, '_'))
    const seen = new Set()
    entries.forEach((entry, i) => {
      const base = names[i]
      const keys = [base, reportName(base)].map(n => n.normalize('NFC').toLowerCase())
      const prefix = keys.some(k => seen.has(k)) ? 'copy-' + (i + 1) + '/' : ''
      keys.forEach(k => seen.add(k))
      files[prefix + base] = entry.output.bytes
      if (zipReports.checked) files[prefix + reportName(base)] = reportData(entry)
    })
    const zipName = stem(byId('zip-name').value.trim().replace(/(?:\.zip)+$/i, ''), 'complete')
    download(zipSync(files, { level: 0 }), zipName + '.zip', 'application/zip')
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
  const hint = el('p', 'User-entered observations are saved in JSON reports. Enable “Include JSON reports in ZIP” to include them in the ZIP. Save it before reprocessing, removing this file or closing the tab.')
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

function recoveryHint(entry) {
  if (!entry.info) return 'Confirm this local PDF opens in Acrobat and try a fresh copy from the source.'
  if (/template conflicts/i.test(entry.error))
    return 'Check the cover in Original preview, then set Report format to Auto-detect and try again.'
  if (/\blayers?\b|optional content|OCProperties/i.test(entry.error))
    return 'Check the Layers panel in Acrobat for hidden or alternate content. Use the original standalone report if available. Avoid flattening the PDF.'
  if (/portfolio|attachment|embedded file|associated file/i.test(entry.error))
    return 'Inspect the file in Acrobat. If the report is inside a collection, save the report itself as a separate PDF and open that copy here.'
  if (entry.info.format === 'line' && /table|row|header|fiscal|funding|phase|column|amount/i.test(entry.error))
    return 'In Original preview, check the fiscal years and the Phase Funding Details rows on both sides of the page break. Review any unusual rows in Acrobat.'
  return 'Compare the report with its source in Acrobat. Keep any unsupported content intact for manual review.'
}

function showResults(entry) {
  const results = byId('results')
  if (entry.error) {
    if (!byId('diagnostics').hidden) byId('diagnostics').open = true
    results.append(el('h3', 'No output created'), el('p', entry.error, 'alert'),
      el('p', 'The original is unchanged. ' + recoveryHint(entry), 'verification'))
    return
  }
  if (!entry.output) return
  const { bytes, report } = entry.output
  const time = Number.isFinite(report.timeMs) ? ' · ' + (report.timeMs / 1000).toFixed(2) + ' s' : ''
  results.append(el('h3', report.limited ? 'Limited repair' : modes[report.mode]), el('p', pages(report.pages) + ' · ' + fileSize(bytes.length) + time))
  const actions = el('div', '', 'group')
  const pdf = el('button', 'Download PDF', 'button primary')
  pdf.prepend(icon('download'))
  pdf.onclick = () => download(bytes, pdfName(entry), 'application/pdf')
  const json = el('button', 'Report (.json)', 'button')
  json.prepend(icon('download'))
  json.onclick = () => download(reportData(entry), reportName(pdfName(entry)), 'application/json')
  pdf.disabled = json.disabled = Boolean(titleChanged(entry))
  if (report.options.customTitle) results.append(el('p','PDF title · ' + report.options.customTitle, 'verification'))
  actions.append(pdf, json)
  if (entry.output.glyphs?.length && !titleChanged(entry)) {
    const review = el('button', 'Review glyphs (' + entry.output.glyphs.length + ')', 'button')
    review.onclick = () => { if (!busy && !reading) reviewGlyphs(entry) }
    actions.append(review)
  }
  if (report.deletedGlyphs?.length)
    results.append(el('p', 'Glyphs deleted from this copy · ' + report.deletedGlyphs.length, 'verification'))
  const { identified, reason, status } = report.pdfUa1
  const ua = el('div', '', 'ua-status')
  ua.id = 'ua-result'
  ua.dataset.status = status
  const summary = identified ? 'PDF/UA-1 identifier included' :
    status === 'withheld' ? 'PDF/UA-1 identifier withheld' :
      status === 'stripped' ? 'Untagged test copy' : 'PDF/UA-1 identification off'
  ua.append(el('strong', summary), el('p', reason))
  const totals = report.preflight?.checks.find(c => c.id === 'totals' && c.status === 'review')
  if (totals) {
    const review = expandable('totals-review', 'Review printed totals (' + totals.count + ')')
    review.append(el('p', totals.note))
    const list = el('ul')
    for (const example of totals.examples) list.append(el('li', example))
    review.append(list)
    if (totals.count > totals.examples.length) review.append(el('p', 'Selected differences shown.'))
    ua.append(review)
  }
  results.append(ua, actions, preflightView(report), pacReview(report), el('h4', 'Changes to this copy'))
  const stats = el('dl')
  const labels = report.mode === 'strip' ? { existingTags: 'Existing tags', outputTags: 'Output tags' } : {
    existingTags: 'Existing tags analyzed', outputTags: 'Output tags', reusedTags: 'Tags reused',
    retypedTags: 'Tags retyped', retainedMCIDs: 'MCIDs retained',
    headingChanges: 'Heading changes', h1: 'H1 count', artifacts: 'Artifacts created',
    tables: 'Tables reconstructed', emptyCells: 'Empty cells added', scopes: 'Header scopes set',
    summaries: 'Summaries updated', links: report.limited ? 'Link descriptions set' : 'Annotations linked'
  }
  if (report.mode === 'repair') {
    labels.existingTables = 'Original tables'
    labels.unassociatedInputRuns = 'Input text runs outside tags'
  }
  if (report.cidRegistriesReconciled) labels.cidRegistriesReconciled = 'Font registries matched'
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
  const choice = mode()
  const targets = queue.filter(entry => !incompatible(entry, choice))
  if (!targets.length) return
  const settings = { totalsPolicy: strictTotals.checked ? 'block' : 'review', template: byId('template').value, ...getOptions() }
  busy = true
  notice()
  // Keep individual previous downloads for skipped files, but never mix them
  // into the ZIP of fresh outputs.
  for (const entry of queue) entry.inBatch = false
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
      const mode = routeMode(entry, choice)
      const removeGlyphs = mode !== 'strip' && settings.tables ? entry.removals || [] : []
      entry.output = await processPDF(await readFile(entry.file), {
        ...settings, mode, ...titleSettings(entry), removeGlyphs, autoGlyphs: autoGlyphs.checked && entry.removals === null
      }, update)
      entry.inBatch = true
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
    (targets.length < queue.length ? ' ' + (queue.length - targets.length) + ' skipped.' : '') +
    (saved < targets.length ? ' See file details for errors.' : ' Review results before use.')
  if (!targets.includes(selected)) selectFile(targets[0])
  refresh()
  if (!document.querySelector('dialog[open]')) {
    if (!byId('results').hidden) byId('results-tab').focus()
  }
}
refresh()

// Keep original-page crops out of the export. Render only near the viewport.
function reviewGlyphs(entry) {
  const dialog = byId('glyph'), list = byId('glyph-list'), help = byId('glyph-help')
  const apply = byId('delete-glyph'), all = byId('all-glyphs'), none = byId('no-glyphs')
  const stop = byId('glyph-stop'), cancel = byId('keep-glyph')
  const candidates = entry.output.glyphs
  let saving = false, closed = false, task
  const source = readFile(entry.file).then(data => {
    if (closed) return
    task = getDocument({data, enableXfa:false, isEvalSupported:false, useWasm:false,
      useWorkerFetch:false, disableAutoFetch:true, wasmUrl:new URL('./decoders/',document.baseURI).href})
    return task.promise
  }).catch(() => null)
  const observer = new IntersectionObserver(changes => {
    for (const change of changes) {
      const crop = change.target
      if (!change.isIntersecting) continue
      observer.unobserve(crop)
      const g = candidates[Number(crop.dataset.index)]
      void (async () => {
        try {
          if (!await source || closed) throw Error()
          const ctx = crop.getContext('2d')
          const page = await (await task.promise).getPage(g.page)
          const scale = 5, viewport = page.getViewport({scale})
          const x = Math.min(Math.max(0, scale*(g.x+g.width/2)-crop.width/2), viewport.width-crop.width)
          const y = Math.min(Math.max(0, scale*(g.y-g.height/3)-crop.height/2), viewport.height-crop.height)
          await page.render({canvasContext:ctx,viewport,transform:[1,0,0,1,-x,-y]}).promise
          if (closed) return
          ctx.lineWidth = 4
          ctx.strokeStyle = '#b73312'
          ctx.strokeRect(g.x*scale-x-3,(g.y-g.height)*scale-y-3,g.width*scale+6,g.height*scale*1.25+6)
        } catch {
          if (!closed) crop.replaceWith(el('p','Preview unavailable. Check the original page.'))
        }
      })()
    }
  }, {root:list, rootMargin:'300px'})
  byId('glyph-info').textContent = entry.file.name + ' · ' + candidates.length + ' flagged. Check to delete, uncheck to restore.'
  const boxes = candidates.map((g,i) => {
    const row = el('label'), box = el('input'), crop = el('canvas')
    box.type = 'checkbox'
    box.disabled = !g.editable
    box.checked = g.deleted
    box.onchange = update
    crop.width = 1080
    crop.height = 312
    crop.dataset.index = i
    crop.setAttribute('aria-label','Original page detail with flagged character outlined')
    row.append(box, 'Page ' + g.page + ' · ' + g.code + ' · ' +
      (!g.editable ? 'Protected' : g.deleted ? 'Removed' : 'Kept'), crop)
    list.append(row)
    observer.observe(crop)
    return box
  })
  function update() {
    const n = boxes.filter(b => b.checked).length
    help.textContent = n + ' selected for deletion. Applying replaces this copy and its review notes.'
    apply.disabled = !boxes.some((b,i) => b.checked !== candidates[i].deleted)
  }
  all.onclick = none.onclick = event => {
    for (const box of boxes) if (!box.disabled) box.checked = event.currentTarget === all
    update()
  }
  stop.onclick = cancel.onclick = () => dialog.close()
  dialog.oncancel = e => { if (saving) e.preventDefault() }
  dialog.onclose = () => {
    closed = true
    observer.disconnect()
    task?.destroy()
    list.replaceChildren()
    all.onclick = none.onclick = apply.onclick = dialog.onclose = dialog.oncancel = null
  }
  apply.onclick = async () => {
    const removeGlyphs = candidates.filter((g,i) => boxes[i].checked).map(g => g.id)
    saving = true
    for (const c of [apply,stop,cancel,all,none,...boxes]) c.disabled = true
    help.textContent = 'Updating this copy and checking PDF/UA eligibility…'
    try {
      const next = await processPDF(await readFile(entry.file), {...entry.output.report.options, removeGlyphs})
      entry.output = next
      entry.removals = removeGlyphs
      selectFile(entry)
      dialog.close()
    } catch (error) {
      help.textContent = 'Previous copy retained. ' + message(error)
    } finally {
      saving = false
      for (const c of [apply,stop,cancel,all,none]) c.disabled = false
      boxes.forEach((b,i) => { b.disabled = !candidates[i].editable })
    }
  }
  update()
  dialog.showModal()
  list.scrollTop = 0
}
