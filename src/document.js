import {
  PDFDocument,
  PDFRef,
  PDFDict,
  PDFArray,
  PDFStream,
  PDFNumber,
  PDFHexString,
  PDFString
} from 'pdf-lib'
import { SaxesParser } from 'saxes'
import { N, raw, get, list, decode, readPage, bin } from './streams.js'
import { features, diagnostics, preservedResources } from './features.js'
export const str = (s) => PDFHexString.fromText(s)
export const key = (page, id) => page + ':' + id
export const name = (o) => o?.decodeText?.()
export const drop = (d, ...keys) => keys.forEach((k) => d.delete(N(k)))
export const value = (d, k) => get(d, k)?.asNumber?.()
export function annotations(p) {
  return list(get(p.node, 'Annots')).map((ref) => ({ ref, dict: p.node.context.lookup(ref) }))
}
export async function load(bytes) {
  if (bytes.byteLength > 80 * 1024 * 1024) throw Error('File exceeds the 80 MiB browser limit.')
  const doc = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true })
  if (!doc.getPageCount() || doc.getPageCount() > 400) throw Error('Select a PDF with 1–400 pages.')
  return doc
}
export function preflight(doc, strip) {
  const c = doc.catalog
  if (get(c, 'Perms') || list(get(get(c, 'AcroForm'), 'Fields')).length || get(get(c, 'AcroForm'), 'XFA'))
    throw Error('Signed documents and interactive forms are outside the safe processing scope.')
  // A save from Acrobat can leave empty indexes and unused objects. Inspect
  // live resources before deciding which operations can be performed.
  sweep(doc.context)
  const f = features(doc)
  if (f.active) throw Error('A signature or active PDF action requires separate review.')
  if (f.names < 0) throw Error('The attachment index is malformed. Check Embedded Files in Acrobat.')
  if (f.portfolio)
    throw Error('This PDF is a portfolio. Open the individual report inside it and select that PDF.')
  if (f.actual)
    throw Error('A structure element supplies ActualText. Preserve the replacement text in Acrobat.')
  for (const [, obj] of f.forms) {
    if (raw(obj.dict, 'StructParents') || /\/MCID\b/.test(decode(obj)))
      throw Error('A nested page form owns marked content. Its structure needs separate review.')
  }
  // Remove only demonstrably empty indexes. Real layers and attachments are
  // retained, then checked when reopening the output.
  for (const key of f.empty) drop(key === 'EmbeddedFiles' ? get(c, 'Names') : c, key)
  const preserved = preservedResources(doc)
  preserved.empty = f.empty
  preserved.layers = f.layers || f.groups.length
  preserved.attachments = f.hasFiles || preserved.fileCount > 0
  preserved.forms = f.forms.length
  for (const p of doc.getPages()) {
    if (!strip) {
      const box = p.getMediaBox(),
        crop = p.getCropBox()
      if (
        p.getRotation().angle ||
        box.x ||
        box.y ||
        Math.abs(box.width - 792) > 1 ||
        Math.abs(box.height - 612) > 1 ||
        crop.x ||
        crop.y ||
        crop.width !== box.width ||
        crop.height !== box.height
      )
        throw Error('Expected unrotated 792 × 612 pt landscape pages with matching crop and media boxes.')
      if (annotations(p).some((a) => name(get(a.dict, 'Subtype')) !== 'Link' || !(a.ref instanceof PDFRef)))
        throw Error('Unexpected annotation type. Check annotations in Acrobat.')
    }
  }
  return preserved
}
export function detect(runs) {
  const text = runs
    .map((t) => t.text)
    .join(' ')
    .replace(/\s+/g, ' ')
  if (!/Highway Bridge Program/i.test(text)) return 'unknown'
  // The two lump sum reports share a title and refer to the same program.
  // Use their distinct cover instructions, including the Non-MPO variant.
  const k = text.toLowerCase().replace(/[\s"“”]/g, '')
  const backup = /lumpsumbackup|backupprojectinformation/.test(k)
  const item = /lumpsumitem|providesthehbplumpsumamounts|summarizeshowmuchhbpfundsshouldbeprogrammedaslumpsum/.test(k)
  const line = /lineitem|individuallylisted/.test(k)
  if (Number(backup) + Number(item) + Number(line) !== 1) return 'unknown'
  if (item) return 'item'
  if (backup) return 'lump'
  if (line) return 'line'
  return 'unknown'
}
// Reconcile forward references with the reverse index instead of trusting either in isolation.
export function inspectTree(doc) {
  const ctx = doc.context,
    root = get(doc.catalog, 'StructTreeRoot'),
    roles = get(root, 'RoleMap')
  const pg = new Map(doc.getPages().map((p, i) => [String(p.ref), i]))
  const nodes = [],
    byMC = new Map(),
    ann = new Map(),
    seen = new Set(),
    nums = new Map(),
    visited = new Set()
  const problems = {
    duplicateReferences: 0,
    invalidParents: 0,
    missingAssociations: 0,
    incorrectParentTree: 0
  }
  function collect(d) {
    if (!d || visited.has(d)) return
    visited.add(d)
    const pairs = list(get(d, 'Nums'))
    for (let i = 0; i < pairs.length; i += 2) nums.set(ctx.lookup(pairs[i])?.asNumber?.(), pairs[i + 1])
    for (const k of list(get(d, 'Kids'))) collect(ctx.lookup(k))
  }
  collect(get(root, 'ParentTree'))
  const reverse = doc.getPages().map((p) => ctx.lookup(nums.get(value(p.node, 'StructParents'))))
  function walk(k, parent, page, depth = 0) {
    if (depth > 100 || nodes.length > 300000) throw Error('Structure exceeds safe processing limits.')
    const d = ctx.lookup(k)
    if (d instanceof PDFArray) {
      for (const item of d.asArray()) walk(item, parent, page, depth + 1)
      return
    }
    if (!d) return
    const here = pg.get(String(raw(d, 'Pg'))) ?? page
    const id = d instanceof PDFNumber ? d.asNumber() : value(d, 'MCID')
    if (id != null) {
      if (here == null || !parent) {
        problems.missingAssociations++
        return
      }
      const k = key(here, id)
      if (byMC.has(k)) problems.duplicateReferences++
      if (reverse[here]?.get?.(id) !== parent.ref) problems.incorrectParentTree++
      byMC.set(k, parent)
      parent.ids.push(k)
      return
    }
    if (raw(d, 'Obj')) {
      const ref = raw(d, 'Obj')
      ann.set(String(ref), parent)
      if (nums.get(value(ctx.lookup(ref), 'StructParent')) !== parent?.ref) problems.incorrectParentTree++
      return
    }
    if (seen.has(d)) {
      problems.duplicateReferences++
      return
    }
    seen.add(d)
    let role = name(get(d, 'S'))
    if (!role) return
    for (let i = 0; i < 8 && get(roles, role); i++) role = name(get(roles, role))
    const ref = k instanceof PDFRef ? k : ctx.getObjectRef(d)
    if (raw(d, 'P') !== (parent?.ref ?? raw(doc.catalog, 'StructTreeRoot'))) problems.invalidParents++
    const entry = { d, ref, role, parent, kids: [], ids: [], index: nodes.length }
    parent?.kids.push(entry)
    nodes.push(entry)
    walk(raw(d, 'K'), entry, here, depth + 1)
  }
  walk(raw(root, 'K'))
  return { root, nodes, byMC, ann, problems }
}
export async function inspect(bytes) {
  const doc = await load(bytes)
  let format = 'unknown'
  try {
    format = detect(readPage(doc.getPage(0), 0).runs)
  } catch {
    /* strip may still be safe */
  }
  const tree = inspectTree(doc)
  return { format, tagged: !!tree.root, tags: tree.nodes.length, pages: doc.getPageCount(), diagnostics: diagnostics(doc, tree, format) }
}
// Replace only the four document properties. Preserve other schemas, namespace
// declarations, packet padding, and embedded descriptions byte for byte.
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#'
const DC = 'http://purl.org/dc/elements/1.1/'
const PDF = 'http://ns.adobe.com/pdf/1.3/'
const titleField = t => (t.uri === DC && ['title','description','subject'].includes(t.local)) ||
  (t.uri === PDF && t.local === 'Keywords')

function titlePacket(xml, title, verify = false) {
  const parser = new SaxesParser({xmlns:true})
  const stack = [], cuts = [], found = []
  let end = -1, current
  parser.on('opentag', t => {
    const parent = stack.at(-1)
    const start = xml.lastIndexOf('<', parser.position-1)
    if (t.uri === RDF && t.local === 'Description' && parent?.uri === RDF && parent.local === 'RDF') {
      const attrs = Object.values(t.attributes)
      t.document = !attrs.some(a => a.uri === RDF && a.local === 'about' && a.value)
      if (t.document && attrs.some(titleField)) {
        // XMP permits simple properties as attributes on rdf:Description.
        const original = xml.slice(start,parser.position)
        const clean = original.replace(/\s+([^\s=]+)\s*=\s*(?:"[^"]*"|'[^']*')/g,
          (value,key) => titleField(t.attributes[key] || {}) ? '' : value)
        cuts.push([start,parser.position,clean])
        if (verify) throw Error('Duplicate metadata attribute after export.')
      }
    }
    if (parent?.document && titleField(t)) current = {start, depth:stack.length, field:t.local, value:''}
    stack.push(t)
  })
  const capture = text => { if (current) current.value += text }
  parser.on('text',capture)
  parser.on('cdata',capture)
  parser.on('closetag', t => {
    stack.pop()
    if (current && current.depth === stack.length) {
      cuts.push([current.start,parser.position,''])
      found.push(current)
      current = null
    }
    if (t.uri === RDF && t.local === 'RDF') {
      if (end >= 0 || t.isSelfClosing) throw Error('Unsupported XMP container for title update.')
      end = xml.lastIndexOf('</',parser.position-1)
    }
  })
  parser.write(xml).close()
  if (end < 0) throw Error('Missing XMP container for title update.')
  if (verify) {
    if (found.length !== 4 || new Set(found.map(f => f.field)).size !== 4 ||
        found.some(f => f.value !== title)) throw Error('XMP title, description or keywords changed during export.')
    return
  }
  const v = title.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
  const alt = '<rdf:Alt><rdf:li xml:lang="x-default">' + v + '</rdf:li></rdf:Alt>'
  const block = '<rdf:Description xmlns:rdf="' + RDF + '" rdf:about="" xmlns:dc="' + DC + '" xmlns:pdf="' + PDF + '">' +
    '<dc:title>' + alt + '</dc:title><dc:description>' + alt + '</dc:description>' +
    '<dc:subject><rdf:Bag><rdf:li>' + v + '</rdf:li></rdf:Bag></dc:subject>' +
    '<pdf:Keywords>' + v + '</pdf:Keywords></rdf:Description>'
  let out = '', pos = 0
  for (const [a,b,s] of cuts) {
    if (a < pos || b > end) throw Error('Overlapping XMP properties.')
    out += xml.slice(pos,a) + s
    pos = b
  }
  return out + xml.slice(pos,end) + block + xml.slice(end)
}

export function verifyTitle(doc, title) {
  if ([doc.getTitle(),doc.getSubject(),doc.getKeywords()].some(value => value !== title))
    throw Error('Document properties changed during export.')
  const xml = new TextDecoder('utf-8',{fatal:true}).decode(bin(decode(get(doc.catalog,'Metadata'))))
  titlePacket(xml,title,true)
}

// Remove inherited identification before validation. A previous assertion cannot be carried
// forward to a newly modified file. Preserve unrelated XMP properties when possible.
export function metadata(doc, title, custom = '') {
  const c = doc.catalog,
    ctx = doc.context,
    m = get(c, 'Metadata')
  if (title) {
    if (custom) {
      doc.setTitle(custom)
      doc.setSubject(custom)
      doc.setKeywords([custom])
    } else if (!doc.getTitle()?.trim()) doc.setTitle(title)
    if (!get(c, 'Lang')) c.set(N('Lang'), PDFString.of('en-US'))
    doc.catalog.getOrCreateViewerPreferences().setDisplayDocTitle(true)
  }
  if (!m && !title) return
  let xml = m
    ? new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(decode(m), (v) => v.charCodeAt(0)))
    : '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"></rdf:RDF></x:xmpmeta>'
  if (/<!DOCTYPE|<!ENTITY/.test(xml)) throw Error('Unsupported metadata encoding.')
  for (const [, prefix] of xml.matchAll(
    /xmlns:([\w-]+)\s*=\s*["']https?:\/\/www\.aiim\.org\/pdfua\/ns\/id\/["']/gi
  )) {
    const prop = prefix + ':(?:part|rev|amd|corr)'
    xml = xml
      .replace(new RegExp('<' + prop + '\\b[^>]*>[^<]*<\\/' + prop + '\\s*>', 'gi'), '')
      .replace(new RegExp('\\s' + prop + '\\s*=\\s*("[^"]*"|\\x27[^\\x27]*\\x27)', 'gi'), '')
    if (new RegExp(prefix + ':', 'i').test(xml))
      throw Error('Cannot safely remove a complex PDF/UA identifier.')
  }
  if (/pdfuaid:part/i.test(xml)) throw Error('Unexpected PDF/UA metadata.')
  if (title && custom) xml = titlePacket(xml,custom)
  else if (title && !/<dc:title\b/.test(xml)) {
    const text = doc.getTitle().replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    xml = xml.replace(
      '</rdf:RDF>',
      () =>
        '<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title><rdf:Alt><rdf:li xml:lang="x-default">' +
        text +
        '</rdf:li></rdf:Alt></dc:title></rdf:Description></rdf:RDF>'
    )
  }
  c.set(
    N('Metadata'),
    ctx.register(ctx.stream(new TextEncoder().encode(xml), { Type: 'Metadata', Subtype: 'XML' }))
  )
}
// pdf-lib normally writes unreachable objects too. Sweep from the trailer to avoid
// stale page streams, parent arrays, tag dictionaries and previous metadata.
export function sweep(ctx) {
  const todo = Object.values(ctx.trailerInfo),
    seen = new Set()
  while (todo.length) {
    const v = todo.pop()
    if (!v || seen.has(v)) continue
    seen.add(v)
    if (v instanceof PDFRef) todo.push(ctx.lookup(v))
    else if (v instanceof PDFDict) for (const [, val] of v.entries()) todo.push(val)
    else if (v instanceof PDFArray) for (const val of v.asArray()) todo.push(val)
    else if (v instanceof PDFStream) todo.push(v.dict)
  }
  for (const [ref] of ctx.enumerateIndirectObjects()) if (!seen.has(ref)) ctx.delete(ref)
}
export function stripTags(doc, parsed) {
  drop(doc.catalog, 'StructTreeRoot', 'MarkInfo')
  for (const [i, page] of doc.getPages().entries()) {
    drop(page.node, 'StructParents')
    if (name(get(page.node, 'Tabs')) === 'S') drop(page.node, 'Tabs')
    for (const { dict } of annotations(page)) drop(dict, 'StructParent')
    page.node.set(N('Contents'), doc.context.register(doc.context.flateStream(parsed[i].render())))
  }
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    const d = obj instanceof PDFStream ? obj.dict : obj
    if (d instanceof PDFDict) drop(d, 'StructParent', 'StructParents', 'SE')
  }
  metadata(doc, null)
}
export async function save(doc) {
  sweep(doc.context)
  return doc.save({ useObjectStreams: true, addDefaultPage: false, updateFieldAppearances: false })
}
