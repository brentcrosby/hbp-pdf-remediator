// Technical diagnostics intentionally use a fixed vocabulary. Never include
// file names, text, layer titles, attachment labels, metadata or object dumps.
import { PDFArray, PDFDict, PDFStream } from 'pdf-lib'
import { N, decode, get, identityEncoding, list, raw } from './streams.js'

function fileTree(ctx, root) {
  if (!root) return 0
  const todo = [root], seen = new Set()
  let count = 0
  while (todo.length) {
    const branch = todo.pop()
    if (!(branch instanceof PDFDict) || seen.has(branch) || seen.size > 8192) return -1
    seen.add(branch)
    const names = get(branch, 'Names'), kids = get(branch, 'Kids')
    if ((names && (!(names instanceof PDFArray) || names.size() % 2)) ||
        (kids && !(kids instanceof PDFArray))) return -1
    count += list(names).length / 2
    for (const k of list(kids)) todo.push(ctx.lookup(k))
  }
  return count
}

export function features(doc) {
  const c = doc.catalog, ctx = doc.context
  const oc = get(c, 'OCProperties'), collection = get(c, 'Collection')
  const layers = list(get(oc, 'OCGs')).length
  const af = get(c, 'AF'), embedded = get(get(c, 'Names'), 'EmbeddedFiles')
  const names = fileTree(ctx, embedded)
  const files = [], forms = [], groups = []
  let composite = false, active = false, actual = false
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    const d = obj instanceof PDFStream ? obj.dict : obj
    if (!(d instanceof PDFDict)) continue
    const type = String(get(d, 'Type')), sub = String(get(d, 'Subtype'))
    if (type === '/EmbeddedFile') files.push([ref, obj])
    if (sub === '/Form' && obj instanceof PDFStream) forms.push([ref, obj])
    if (type === '/OCG' || type === '/OCMD') groups.push([ref, d])
    if (sub === '/Type0') composite = true
    if (type === '/Sig' || raw(d, 'ByteRange') || ['/JavaScript', '/Launch', '/GoToE'].includes(String(get(d, 'S')))) active = true
    if (raw(d, 'ActualText') && raw(d, 'S')) actual = true
  }
  const associated = list(af).length
  const hasFiles = names > 0 || associated > 0 || files.length > 0
  const portfolio = !!collection && (hasFiles || !(collection instanceof PDFDict) || collection.keys().length > 0)
  const empty = []
  if (oc && !layers && !groups.length && oc instanceof PDFDict &&
      (!get(oc,'OCGs') || get(oc,'OCGs') instanceof PDFArray)) empty.push('OCProperties')
  if (collection && !portfolio) empty.push('Collection')
  if (af && !associated) empty.push('AF')
  if (embedded && names === 0) empty.push('EmbeddedFiles')
  return { oc, layers, groups, collection, portfolio, af, associated, embedded, names, files, hasFiles,
    forms, composite, active, actual, empty }
}

export function diagnostics(doc, tree, format) {
  const f = features(doc), form = get(doc.catalog, 'AcroForm')
  const label = { line: 'Line Item', item: 'Lump Sum Item', lump: 'Lump Sum Backup' }[format] || 'Template not detected'
  const state = (value, used) => !value ? 'absent' : used ? 'present' : 'empty'
  return [
    'PDF Remediator v0.9.0 · ' + label + ' · ' + (tree.root ? 'tag tree present' : 'untagged'),
    'Layer settings (OCProperties) · ' + state(f.oc, f.layers || f.groups.length) +
      (f.oc ? ' · ' + f.layers + ' listed groups' : ''),
    'Portfolio (Collection) · ' + state(f.collection, f.portfolio),
    'Associated files (AF) · ' + state(f.af, f.associated),
    'Attachment index (EmbeddedFiles) · ' + (f.names < 0 ? 'malformed' : state(f.embedded, f.names)) +
      ' · ' + f.files.length + ' embedded streams',
    'Page forms · ' + f.forms.length + ' · Composite fonts · ' + (f.composite ? 'yes' : 'no'),
    'Interactive fields · ' + (list(get(form, 'Fields')).length || !!get(form, 'XFA') ? 'yes' : 'no') +
      ' · Signature or active content · ' + (f.active || get(doc.catalog, 'Perms') ? 'yes' : 'no'),
    'Tag replacement text · ' + (f.actual ? 'yes' : 'no')
  ]
}

// Compare opaque attachment and form bytes without interpreting attached files.
// Keep this record inside the worker and out of downloadable diagnostics.
export function preservedResources(doc, f = features(doc)) {
  const ctx = doc.context
  const files = new Map(f.files)
  for (const [, d] of ctx.enumerateIndirectObjects()) {
    if (!(d instanceof PDFDict)) continue
    const ef = get(d, 'EF')
    if (!(ef instanceof PDFDict)) continue
    for (const [, ref] of ef.entries()) {
      const stream = ctx.lookup(ref)
      if (!(stream instanceof PDFStream)) throw Error('An attachment stream is missing or invalid.')
      files.set(ref, stream)
    }
  }
  const parts = [...files, ...f.forms].map(([ref, ob]) => {
    if (!(ob instanceof PDFStream)) throw Error('An embedded file has an invalid stream.')
    return [String(ref), ob.getContents()]
  })
  return { parts, fileCount: files.size,
    catalog: [f.oc, f.af, f.embedded, f.collection, ...f.groups.map(([, d]) => d)].map(v => String(v)) }
}

export function verifyPreservedResources(doc, prior) {
  const result = preservedResources(doc)
  if (result.parts.length !== prior.parts.length || result.fileCount !== prior.fileCount ||
      JSON.stringify(result.catalog) !== JSON.stringify(prior.catalog))
    throw Error('A layer, attachment or page form changed during export. The original is unchanged.')
  const map = new Map(result.parts)
  for (const [key, data] of prior.parts) {
    const after = map.get(key)
    if (!after || after.length !== data.length || after.some((b,i) => b !== data[i]))
      throw Error('An attachment or page background failed the preservation check.')
  }
}

// FileMaker's DLIdent-H font pairs sometimes disagree on the registry name.
// Only reconcile the known pair after verifying the complete identity mapping.
// A shared descendant with a different encoding is never changed.
function registry(dict) {
  return { name: get(dict, 'Registry')?.decodeText?.(), order: get(dict, 'Ordering')?.decodeText?.(),
    supplement: get(dict, 'Supplement')?.asNumber?.() }
}
export function cidPairs(doc) {
  const pairs = []
  for (const [, font] of doc.context.enumerateIndirectObjects()) {
    if (!(font instanceof PDFDict) || String(get(font, 'Subtype')) !== '/Type0') continue
    const enc = get(font, 'Encoding')
    const descendants = get(font, 'DescendantFonts')
    if (!(descendants instanceof PDFArray) || descendants.size() !== 1)
      throw Error('A composite font has an unsupported descendant array.')
    const child = descendants.lookup(0)
    const src = registry(get(child, 'CIDSystemInfo')), dst = registry(get(enc?.dict, 'CIDSystemInfo'))
    const compatible = ['/Identity-H','/Identity-V'].includes(String(enc instanceof PDFStream ? null : enc)) ||
      !!(dst.name && dst.order && src.name === dst.name && src.order === dst.order &&
        src.supplement >= 0 && src.supplement <= dst.supplement)
    pairs.push({ child, enc, src, dst, compatible })
  }
  return pairs
}
export function normalizeCID(doc) {
  const pairs = cidPairs(doc), done = new Set()
  for (const { child, enc, src, dst } of pairs) {
    if (done.has(child) || !(enc instanceof PDFStream) || String(get(enc.dict, 'CMapName')) !== '/DLIdent-H' ||
        String(get(child, 'Subtype')) !== '/CIDFontType2' || String(get(child, 'CIDToGIDMap')) !== '/Identity' ||
        src.name !== 'Adobe' || dst.name !== 'Datalogics' || src.order !== 'Identity' || dst.order !== 'Identity' ||
        src.supplement !== 0 || dst.supplement !== 0 ||
        pairs.some(p => p.child === child && p.enc !== enc) || !identityEncoding(enc)) continue
    const program = decode(enc).replace(/%[^\r\n]*/g, '')
    if (!/\/Registry\s*\(Datalogics\)\s+def\s+\/Ordering\s*\(Identity\)\s+def\s+\/Supplement\s+0\s+def/.test(program)) continue
    child.set(N('CIDSystemInfo'), raw(enc.dict, 'CIDSystemInfo'))
    done.add(child)
  }
  return done.size
}
