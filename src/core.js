import { glyphReview } from './glyphs.js'
import { readPage, get } from './streams.js'
import {
  drop,
  inspectTree,
  metadata,
  verifyTitle,
  load,
  preflight,
  detect,
  stripTags,
  save,
  annotations,
  key,
  value
} from './document.js'
import { layout } from './layout.js'
import { writeStructure, preserveStructure, oldSummary } from './structure.js'
import { scan } from './check.js'
import { finishUa, verifyIdentification } from './ua.js'
import { normalizeCID, verifyPreservedResources } from './features.js'
export { inspect } from './document.js'

// The remediator mutates a separate in-memory document. Always rescan the
// original bytes and the serialized copy rather than trusting the repair plan.
async function auditCopies(input, output, report, progress, recheck) {
  const started = performance.now()
  report.version = '0.9.0'
  report.sha256 = null
  report.pac3Executed = false
  for (const [field, bytes, description, fraction] of [
    ['preflightBefore', input, 'input', 0.88],
    ['preflight', output, 'export', 0.92]
  ]) {
    progress(fraction, 'Running local accessibility checks on the ' + description)
    try {
      report[field] = await scan(bytes)
    } catch (error) {
      report[field] = null
      const reason = String(error?.message || 'Unsupported PDF features.').slice(0, 240)
      report[field + 'Error'] = reason
      report.warnings.push('Incomplete local checks on the ' + description + '. ' + reason)
    }
  }
  output = await finishUa(output, report, recheck, scan, progress)
  if (report.mode !== 'strip') {
    if (report.preflight?.stats.visibleTextShows && report.preflight.checks.some(c => c.id === 'notdef-winansi' && c.status === 'untested'))
      report.warnings.push('Some glyphs could not be verified locally. Check font coverage in PAC 3 and veraPDF before use.')
    if (report.pdfUa1.status === 'withheld')
      report.warnings.push('PDF/UA-1 identifier withheld. ' + report.pdfUa1.reason)
    report.manual.push('Run PAC 3 and Acrobat on this exact file. Resolve outstanding issues and repeat checks after any edits.')
  }
  try {
    const hash = await globalThis.crypto.subtle.digest('SHA-256', output)
    report.sha256 = Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('')
  } catch {
    report.warnings.push('This browser could not calculate a file fingerprint. Confirm you select the same export in PAC 3.')
  }
  if (report.preflight && report.preflightBefore) {
    const before = new Map(report.preflightBefore.checks.map(c => [c.id, c]))
    report.preflightChanges = []
    for (const next of report.preflight.checks) {
      const prev = before.get(next.id)
      if (!prev || (prev.status === next.status && prev.count === next.count)) continue
      // A check that no longer applies is distinct from a resolved failure.
      report.preflightChanges.push({
        id: next.id, group: next.group,
        before: { status: prev.status, count: prev.count },
        after: { status: next.status, count: next.count }
      })
    }
  }
  report.preflightTimeMs = Math.round(performance.now() - started)
  return output
}
const defaults = {
  mode: 'repair',
  template: 'auto',
  running: true,
  numbers: true,
  decorative: true,
  headings: true,
  links: true,
  tables: true,
  summaries: true,
  order: true,
  metadata: true
}
function verifyPlan(plan, runs) {
  const seen = new Set(),
    ids = new Set(),
    headers = []
  function check(n) {
    if (!n.role) {
      if (seen.has(n)) throw Error('Duplicate text association detected.')
      seen.add(n)
      return
    }
    if (n.id) {
      if (ids.has(n.id)) throw Error('Repeated header identifier.')
      ids.add(n.id)
    }
    if (n.headers) headers.push(...n.headers)
    if (n.role === 'Table') {
      const width = n.kids[0].kids.length
      const spans = Array(width).fill(0)
      for (const row of n.kids) {
        let c = 0
        for (const cell of row.kids) {
          while (spans[c]) c++
          for (let i = 0; i < (cell.colSpan || 1); i++, c++) {
            if (spans[c] || c >= width) throw Error('Table spans overlap.')
            spans[c] = cell.rowSpan || 1
          }
        }
        if (spans.includes(0)) throw Error('Missing logical table cells.')
        spans.forEach((s, i) => (spans[i] = s - 1))
      }
      if (spans.some(Boolean)) throw Error('Row span extends beyond table.')
    }
    n.kids.forEach(check)
  }
  plan.forEach(check)
  if (headers.some((x) => !ids.has(x)) || seen.size !== runs.length || !runs.every((t) => seen.has(t)))
    throw Error('Unmatched text or header associations. Export stopped.')
}
async function verify(bytes, doc, report, parsed, options, preserved, identified = false) {
  const result = await load(bytes),
    tree = inspectTree(result),
    strip = report.mode === 'strip'
  if (options.customTitle) verifyTitle(result,options.customTitle)
  if (options.summaryTitle && tree.nodes.some(n => n.role === 'Table' &&
      oldSummary(result.context,n.d) !== options.summaryTitle))
    throw Error('A table summary did not match the requested title.')
  if (result.getPageCount() !== doc.getPageCount()) throw Error('Page count changed.')
  if (strip) {
    if (tree.root || get(result.catalog, 'MarkInfo') || tree.nodes.length)
      throw Error('Tag removal could not be confirmed.')
  } else if (report.limited) {
    if (tree.nodes.length !== report.outputTags || tree.nodes.filter((n) => n.role === 'H1').length !== 1)
      throw Error('Unexpected change to the preserved tree.')
    if (Object.values(tree.problems).some(Boolean))
      report.warnings.push(
        'Existing structural errors remain. Check the original parent tree and references.'
      )
  } else if (
    tree.nodes.length !== report.outputTags ||
    Object.values(tree.problems).some(Boolean) ||
    tree.nodes.filter((n) => n.role === 'H1').length !== 1
  )
    throw Error('The exported structure failed a reference or heading check.')
  if (!strip && !report.limited) {
    let previous = 0
    for (const n of tree.nodes) {
      if (!/^H[1-6]$/.test(n.role)) continue
      const level = Number(n.role[1])
      if (level > previous + 1)
        throw Error(
          'Heading order would skip a level. Enable heading and reading order corrections or review this layout manually.'
        )
      previous = level
    }
  }
  verifyIdentification(result, identified)
  verifyPreservedResources(result, preserved)
  const ids = new Set()
  for (const [i, p] of result.getPages().entries()) {
    const q = doc.getPage(i)
    if (
      p.getWidth() !== q.getWidth() ||
      p.getHeight() !== q.getHeight() ||
      annotations(p).length !== annotations(q).length
    )
      throw Error('Page or annotation count mismatch.')
    if (report.limited) continue
    const reread = readPage(p, i, strip)
    if (JSON.stringify(reread.layerEvents) !== JSON.stringify(parsed[i].layerEvents))
      throw Error('Layer boundaries changed on page ' + (i + 1) + '. Export stopped.')
    if (strip) {
      if (
        value(p.node, 'StructParents') != null ||
        annotations(p).some((a) => value(a.dict, 'StructParent') != null)
      )
        throw Error('Stale structural parent.')
      if (reread.markedCount) throw Error('Obsolete marked content was retained.')
    } else {
      if (reread.runs.length !== parsed[i].runs.length || reread.paint.length !== parsed[i].paint.length)
        throw Error('Content operation count mismatch.')
      for (const [j, t] of reread.runs.entries()) {
        const src = parsed[i].runs[j]
        if (src.text !== t.text || Math.abs(src.x - t.x) > 0.01 || Math.abs(src.y - t.y) > 0.01)
          throw Error('Text or position changed on page ' + (i + 1))
        if (
          src.group.art
            ? t.old != null
            : t.old !== src.group.id || tree.byMC.get(key(i, t.old))?.ref !== src.owner.ref
        )
          throw Error('Content mapping mismatch.')
        if (t.old != null) ids.add(key(i, t.old))
      }
      if (options.links && annotations(p).some((a) => tree.ann.get(String(a.ref))?.role !== 'Link'))
        throw Error('Missing link reference.')
    }
  }
  if (!strip && !report.limited && ids.size !== tree.byMC.size)
    throw Error('Orphaned marked-content references.')
}
export async function processPDF(bytes, opts = {}, onProgress = () => {}) {
  const start = performance.now(),
    { removeGlyphs = [], autoGlyphs = false, ...settings } = opts,
    options = { ...defaults, ...settings },
    mode = options.mode,
    strip = mode === 'strip'
  const custom = strip || !options.metadata ? '' : (options.customTitle || '').trim()
  if (/[\x00-\x1f\ufffe\uffff\ud800-\udfff]/u.test(custom)) throw Error('Use a single line of valid text for the PDF title.')
  options.customTitle = custom
  options.summaryTitle = options.summaries && options.summaryStyle !== 'automatic' ? custom : ''
  if (!['strip', 'repair', 'full'].includes(mode)) throw Error('Unknown processing mode.')
  onProgress(0.02, 'Inspecting the original PDF')
  const doc = await load(bytes),
    tree = inspectTree(doc)
  const preserved = preflight(doc, strip)
  if (mode === 'repair' && !tree.root)
    throw Error('No existing tag tree. Auto-tag a copy in Acrobat or select Full Auto-Tagging.')
  if (mode === 'full' && tree.root)
    throw Error('This file is already tagged. Use Repair or supply a separate untagged copy.')
  const review = glyphReview(removeGlyphs, autoGlyphs)
  const parsed = []
  for (const [i, p] of doc.getPages().entries()) {
    onProgress(
      0.05 + (0.35 * i) / doc.getPageCount(),
      'Reading page ' + (i + 1) + ' of ' + doc.getPageCount()
    )
    try {
      parsed.push(readPage(p, i, strip, strip || !options.tables ? null : review))
    } catch (e) {
      throw Error('Page ' + (i + 1) + ' — ' + e.message)
    }
  }
  let format = 'unknown'
  try {
    format = detect(strip ? readPage(doc.getPage(0), 0).runs : parsed[0].runs)
  } catch {
    /* unknown allowed for strip */
  }
  const report = {
    format,
    mode,
    pages: parsed.length,
    existingTags: tree.nodes.length,
    outputTags: 0,
    existingTables: tree.nodes.filter((n) => n.role === 'Table').length,
    headingChanges: 0,
    h1: 0,
    artifacts: 0,
    tables: 0,
    emptyCells: 0,
    scopes: 0,
    summaries: 0,
    links: 0,
    reusedTags: 0,
    retypedTags: 0,
    inputTreeIssues: tree.problems,
    retainedMCIDs: 0,
    unassociatedInputRuns: 0,
    warnings: [],
    manual: [],
    options
  }
  if (review.wanted.size) throw Error('The selected glyph could not be matched. Reopen the original file.')
  report.deletedGlyphs = review.removed
  if (review.removed.length) report.manual.push('Glyph deletions are listed in deletedGlyphs. Verify the surrounding text on each affected page.')
  report.catalogChecks = { emptyIndexesRemoved: preserved.empty, layerGroups: preserved.layers,
    attachmentsRetained: preserved.attachments, pageFormsRetained: preserved.forms }
  if (preserved.layers) report.manual.push('Layer settings retained. Compare default visibility and print views in Acrobat.')
  if (preserved.attachments) report.manual.push('Attached or associated files were retained. Check attachments separately.')
  if (preserved.forms) report.manual.push('Page forms retained. Check backgrounds against the accessible text.')
  if (strip) {
    onProgress(0.5, 'Removing structural associations')
    stripTags(doc, parsed)
    report.manual.push('Untagged test baseline only. Never distribute this copy as an accessible report.')
  } else {
    if (options.template !== 'auto' && options.template !== format)
      throw Error('The selected template conflicts with the cover text. Check the original report.')
    if (format === 'unknown') throw Error('Unrecognized report cover. No template-based changes were made.')
    if (!options.tables && mode === 'full')
      throw Error('Full auto-tagging requires table reconstruction to preserve financial semantics.')
    const disabled = Object.keys(options).filter((k) => options[k] === false)
    if (disabled.length)
      report.warnings.push(
        'Disabled options need separate review — ' +
          disabled.join(', ') +
          '. One H1 is still required. Automatic PDF/UA-1 identification is off for this run.'
      )
    onProgress(0.43, 'Matching fiscal columns and reading order')
    const runs = parsed.map((p) => p.runs)
    const plan = layout(runs, format, options, report.warnings)
    if (!plan.some((t) => t.role === 'Table')) throw Error('No supported financial table was recognized.')
    verifyPlan(plan, runs.flat())
    onProgress(0.53, 'Associating page content and annotations')
    const title = (options.tables ? writeStructure : preserveStructure)(
      doc,
      parsed,
      plan,
      tree,
      options,
      report
    )
    if (options.tables && options.metadata) report.cidRegistriesReconciled = normalizeCID(doc)
    metadata(doc, options.metadata ? title : null, custom)
    if (options.summaryTitle) report.manual.push('The document title was used for every table summary. Check whether readers need table-specific descriptions.')
    if (!report.limited && mode === 'repair') {
      report.amountRunsRecovered = runs
        .flat()
        .filter(
          (t) =>
            t.page > 0 &&
            /^[-+−]?\d{1,3}(?:,\d{3})+$/.test(t.text.trim()) &&
            !tree.byMC.has(key(t.page, t.old)) &&
            t.owner.role !== 'Artifact'
        ).length
    }
    if (runs.some((page) => page.some((t) => t.invisible)))
      report.manual.push(
        'Compare the OCR layer with the page images, especially IDs, punctuation, signs, totals and links. No OCR text was replaced.'
      )
    report.manual.push(
      'Review reading order, headings, lists, contrast, link labels and keyboard navigation.',
      'Confirm each financial row against its source and fiscal year, including empty cells and negative values.'
    )
  }
  if (!report.limited) {
    // Named dictionaries can be shared across pages. Delay cleanup until
    // every occurrence has been resolved and any text attributes preserved.
    for (const page of parsed) for (const prop of page.namedIds) drop(prop, 'MCID')
  }
  onProgress(0.76, 'Saving a new PDF copy')
  const out = await save(doc)
  onProgress(0.84, 'Reopening and checking the export')
  await verify(out, doc, report, parsed, options, preserved)
  const finalBytes = await auditCopies(bytes, out, report, onProgress,
    candidate => verify(candidate, doc, report, parsed, options, preserved, true))
  report.timeMs = Math.round(performance.now() - start)
  onProgress(1, 'Export ready for review')
  return { bytes: finalBytes, report, glyphs: review.candidates }
}
