import { cidPairs } from './features.js'
import { glyphProbe } from './glyphs.js'
// Independent, read-only subset for HBP reports. No PAC binaries or services.
import { PDFArray, PDFDict, PDFString, PDFHexString, PDFStream } from 'pdf-lib'
import { SaxesParser } from 'saxes'
import { get, raw, list, decode, bin, operators, readPage } from './streams.js'
import { annotations, value, name, key, detect, load, inspectTree } from './document.js'
import { tables } from './tables.js'
const syntax = 'PDF Syntax',
  fonts = 'Fonts',
  content = 'Content',
  embedded = 'Embedded Files',
  lang = 'Natural Language',
  elem = 'Structure Elements',
  tree = 'Structure Tree',
  role = 'Role Mapping',
  alt = 'Alternate Descriptions',
  meta = 'Metadata',
  settings = 'Document Settings'
const groups = [syntax, fonts, content, embedded, lang, elem, tree, role, alt, meta, settings]
const str = (x) => (x instanceof PDFString || x instanceof PDFHexString ? x.decodeText().trim() : '')
const flag = (d, k) => get(d, k)?.asBoolean?.()
const std = new Set(
  'Document Part Art Sect Div BlockQuote Caption TOC TOCI Index NonStruct Private P H H1 H2 H3 H4 H5 H6 L LI Lbl LBody Table TR TH TD THead TBody TFoot Span Quote Note Reference BibEntry Code Link Annot Ruby Warichu RB RT RP WT WP Figure Formula Form'.split(
    ' ',
  ),
)
const parentOf = (n, s) => {
  for (let a = n; a; a = a.parent) if (a.role === s) return a
}
const validId = (v) => Number.isSafeInteger(v) && v >= 0
function xmp(m) {
  const p = new SaxesParser({ xmlns: true }),
    data = { title: '', part: '' },
    stack = []
  const prop = (t) =>
    t.uri === 'http://www.aiim.org/pdfua/ns/id/' && t.local === 'part'
      ? 'part'
      : t.uri === 'http://purl.org/dc/elements/1.1/' && t.local === 'title'
        ? 'title'
        : ''
  const s = decode(m)
  if (s.length > 4000000 || /<!DOCTYPE|<!ENTITY/i.test(s)) throw Error('Unsupported XMP syntax or size')
  p.on('opentag', (t) => {
    stack.push(prop(t) || stack.at(-1))
    for (const a of Object.values(t.attributes)) if (prop(a)) data[prop(a)] += a.value
  })
  const capture = (v) => {
    if (stack.at(-1)) data[stack.at(-1)] += v
  }
  p.on('closetag', () => stack.pop())
  p.on('text', capture)
  p.on('cdata', capture)
  p.write(new TextDecoder('utf-8', { fatal: true }).decode(bin(s))).close()
  return data
}
export async function scan(input) {
  const bytes = new Uint8Array(input),
    doc = await load(bytes),
    ctx = doc.context,
    cat = doc.catalog,
    pages = doc.getPages()
  const { nodes, root, byMC, problems } = inspectTree(doc)
  const checks = [],
    stats = {
      explicitHeaderLinks: 0,
      emptyDataCells: 0,
      rows: 0,
      headers: 0,
      spanningCells: 0,
      amountRuns: 0,
      textShows: 0,
      visibleTextShows: 0,
      labelledOcrUrlDifferences: 0,
      ocrRuns: 0,
      markedIds: 0,
      annotations: 0,
    }
  function rule(group, id, label, basis, required = true, note = '', severity = 'issue') {
    const rec = {
      group,
      id,
      label,
      basis: /^\d\d-/.test(basis) ? 'Matterhorn ' + basis : basis,
      status: required === true ? 'clear' : required || 'na',
      note,
      count: 0,
      examples: [],
    }
    checks.push(rec)
    const hit = (where) => {
      if (rec.status === 'untested' || rec.status === 'na') return
      rec.status = severity
      rec.count++
      if (rec.examples.length < (id === 'totals' ? 100 : 8)) rec.examples.push(String(where).slice(0, 220))
    }
    hit.record = rec
    return hit
  }
  const test = (g, id, label, basis, condition, detail, applies = true, severity = 'issue', note = '') => {
    const hit = rule(g, id, label, basis, applies, note, severity)
    if (!condition) hit(detail)
  }
  const loc = (n) => (n ? n.role + ' · object ' + (n.ref?.objectNumber ?? '#' + n.index) : 'No owner')
  const pageNo = (i) => 'Page ' + (i + 1)
  const tagged = nodes.length > 0
  const rows = nodes.filter((n) => n.role === 'Table')
  const docIds = new Map(),
    index = new Map(),
    parents = new Map()
  const classMap = get(root, 'ClassMap')
  function attribute(n, owner, k) {
    const all = [
      ...list(get(n.d, 'C')).flatMap((a) => list(get(classMap, name(ctx.lookup(a))))),
      ...list(get(n.d, 'A')),
    ]
    let found
    for (const a of all) {
      const obj = ctx.lookup(a)
      if (obj instanceof PDFDict && name(get(obj, 'O')) === owner && raw(obj, k)) found = get(obj, k)
    }
    return found
  }
  const sig = new TextDecoder().decode(bytes.subarray(0, 1024))
  const tail = new TextDecoder().decode(bytes.slice(-4096))
  test(
    syntax,
    'pdf-frame',
    'PDF header and final trailer markers',
    'PDF syntax',
    /%PDF-\d\.\d/.test(sig) && /startxref\s+\d+\s+%%EOF\s*$/.test(tail),
    'Missing header, startxref or final EOF marker.',
  )
  rule(
    syntax,
    'pdf-full',
    'Complete parser and cross-reference validation',
    'Scope',
    'untested',
    'This parser can recover from errors. Use an independent syntax validator.',
  )
  const x = get(cat, 'Metadata')
  let xml
  try {
    if (x) xml = xmp(x)
  } catch {}
  test(
    meta,
    'xmp',
    'Catalog metadata stream',
    '06-001',
    x instanceof PDFStream,
    'No catalog metadata stream.',
  )
  test(
    meta,
    'xmp-read',
    'XMP parsed as UTF-8 XML',
    'Parser',
    !!xml,
    'Unreadable or unsupported XMP. Inspect manually.',
    !!x,
    'review',
  )
  test(
    meta,
    'ua-id',
    'PDF/UA-1 identification in XMP',
    '06-002',
    xml?.part.trim() === '1',
    'The PDF has no readable PDF/UA-1 identification.',
    x && !xml ? 'untested' : true,
    'issue',
    'An identifier alone does not establish accessibility. Verify semantics and run external checks.',
  )
  test(
    meta,
    'title',
    'Nonempty XMP document title',
    '06-003',
    !!xml?.title.trim(),
    'A title in document properties alone is insufficient.',
    x && !xml ? 'untested' : true,
  )
  const mark = get(cat, 'MarkInfo')
  test(
    settings,
    'marked',
    'Document marked as tagged',
    'PDF structure',
    flag(mark, 'Marked') === true,
    'Missing MarkInfo or Marked is not true.',
  )
  test(
    settings,
    'suspect',
    'No unresolved Suspects flag',
    '01-007',
    flag(mark, 'Suspects') !== true,
    'The document sets Suspects to true.',
  )
  test(
    settings,
    'display',
    'Display document title',
    '07-001/002',
    flag(get(cat, 'ViewerPreferences'), 'DisplayDocTitle') === true,
    'Set ViewerPreferences /DisplayDocTitle to true.',
  )
  test(
    settings,
    'outline',
    'Long reports have bookmarks',
    'Project',
    !!get(get(cat, 'Outlines'), 'First'),
    'Review document navigation.',
    pages.length > 20,
    'review',
  )
  const oc = get(cat, 'OCProperties'),
    cs = [get(oc, 'D'), ...list(get(oc, 'Configs')).map((c) => ctx.lookup(c))].filter(Boolean)
  test(
    settings,
    'layers',
    'Named layer configurations without AS',
    '20-001–003',
    cs.every((c) => str(get(c, 'Name')) && !raw(c, 'AS')),
    'An optional content configuration is unnamed or includes AS.',
    !!oc,
  )
  const form = get(cat, 'AcroForm')
  rule(
    settings,
    'xfa',
    'Dynamic XFA',
    '25-001',
    get(form, 'XFA') ? 'untested' : false,
    'Interactive XFA requires a separate validator.',
  )
  rule(
    settings,
    'encrypted',
    'Encrypted document permissions',
    '26-001/002',
    false,
    'Encrypted inputs are rejected when opening.',
  )
  const out = get(cat, 'Outlines'),
    outCount = Math.abs(value(out, 'Count') || 0)
  test(
    settings,
    'outline-volume',
    'Bookmark volume',
    'Project',
    outCount <= pages.length * 10,
    'The outline reports ' + outCount + ' entries for ' + pages.length + ' pages. Review usefulness.',
    !!out,
    'review',
    'The threshold of ten entries per page is a local navigation heuristic.',
  )
  const dl = str(get(cat, 'Lang'))
  test(
    lang,
    'document-lang',
    'Default document language',
    'Project',
    !!dl,
    'Set the document language. Local overrides may supply language for some content.',
  )
  const lbad = rule(
    lang,
    'lang-override',
    'Language overrides on tags',
    'Language review',
    tagged,
    'Checks language tag syntax, not accuracy.',
    'review',
  )
  for (const n of [cat, ...nodes.map((n) => n.d)]) {
    const v = get(n, 'Lang')
    if (v)
      try {
        Intl.getCanonicalLocales(str(v))
      } catch {
        lbad('Malformed or unsupported language at ' + (ctx.getObjectRef(n) || 'catalog'))
      }
  }
  const files = [],
    forms = []
  for (const [ref, ob] of ctx.enumerateIndirectObjects()) {
    const d = ob instanceof PDFStream ? ob.dict : ob
    if (!(d instanceof PDFDict)) continue
    if (get(d, 'EF')) files.push([ref, d])
    if (name(get(d, 'Subtype')) === 'Form') forms.push(ref)
  }
  const ef = rule(
    embedded,
    'files',
    'Embedded file names in F and UF',
    '21-001',
    files.length > 0,
    'Examines file specifications with EF. No attachment is opened.',
  )
  for (const [ref, f] of files) if (!str(get(f, 'F')) || !str(get(f, 'UF'))) ef('File specification ' + ref)
  if (get(get(cat, 'Names'), 'EmbeddedFiles') && !files.length)
    rule(embedded, 'files-unknown', 'Unresolved attachment names', 'Scope', 'untested')
  if (forms.length)
    rule(
      content,
      'forms',
      'Nested Form XObject content',
      '30-001/002',
      'untested',
      'Only top-level page streams are scanned. Treat dependent page findings as partial.',
    )
  test(
    tree,
    'tree',
    'Accessible structure tree with elements',
    'PDF structure',
    !!root && tagged,
    'No usable structure tree.',
  )
  for (const [k, label] of Object.entries({
    duplicateReferences: 'Unique structure and content references',
    invalidParents: 'Correct structure parents',
    missingAssociations: 'Content page and owner known',
    incorrectParentTree: 'Forward references match ParentTree',
  })) {
    const hit = rule(tree, k, label, 'PDF structure', tagged)
    if (problems[k]) {
      hit(problems[k] + ' inconsistent reference(s)')
      hit.record.count = problems[k]
    }
  }
  const idHit = rule(
    tree,
    'id',
    'Unique element IDs and matching IDTree',
    'PDF structure',
    nodes.some((n) => raw(n.d, 'ID')) || !!get(root, 'IDTree'),
  )
  const numHit = rule(tree, 'number-tree', 'ParentTree order and key ownership', 'PDF structure', tagged)
  function parseTree(node, dest, named, hit) {
    const seen = new Set()
    function visit(t, depth) {
      if (!t || depth > 32 || seen.has(t)) {
        hit('Invalid child or cycle in index')
        return
      }
      seen.add(t)
      const pairs = list(get(t, named ? 'Names' : 'Nums')),
        children = list(get(t, 'Kids'))
      if (pairs.length % 2 || (pairs.length && children.length)) hit('Malformed leaf or mixed index node')
      let prev
      for (let i = 0; i < pairs.length; i += 2) {
        const obj = ctx.lookup(pairs[i]),
          v = named ? str(obj) : obj?.asNumber?.()
        if ((named ? !v : !validId(v)) || dest.has(v) || (!named && prev != null && prev >= v))
          hit('Invalid or duplicate index key ' + v)
        dest.set(v, pairs[i + 1])
        prev = v
      }
      for (const child of children) visit(ctx.lookup(child), depth + 1)
    }
    if (node) visit(node, 0)
  }
  parseTree(get(root, 'ParentTree'), parents, false, numHit)
  parseTree(get(root, 'IDTree'), index, true, idHit)
  const objr = new Map(),
    parentKeys = new Set()
  const annHit = rule(tree, 'objr', 'Object references resolve once', 'PDF structure', tagged)
  for (const n of nodes) {
    const id = str(get(n.d, 'ID'))
    if (id) {
      if (docIds.has(id) || index.get(id) !== n.ref) idHit(loc(n))
      docIds.set(id, n)
    }
    for (const child of list(get(n.d, 'K'))) {
      const d = ctx.lookup(child)
      if (!(d instanceof PDFDict) || !raw(d, 'Obj')) continue
      const ref = raw(d, 'Obj')
      if (objr.has(ref) || !ctx.lookup(ref) || name(get(d, 'Type')) !== 'OBJR') annHit(loc(n))
      objr.set(ref, { owner: n, page: raw(d, 'Pg') || raw(n.d, 'Pg') })
    }
  }
  const attrReview = rule(
    tree,
    'private-attributes',
    'Application-specific ADBE attributes on tags',
    'Compatibility review',
    tagged,
    'Private attributes can produce viewer-specific warnings. They are not a confirmed PAC 3 failure.',
    'review',
  )
  for (const n of nodes) {
    if (
      list(get(n.d, 'A')).some((r) => {
        const d = ctx.lookup(r)
        return (
          d instanceof PDFDict &&
          (/^ADBE_/.test(name(get(d, 'O')) || '') || d.keys().some((k) => /^ADBE_/.test(name(k))))
        )
      })
    )
      attrReview(loc(n))
  }
  for (const [id, ref] of index)
    if (!docIds.has(id) || docIds.get(id).ref !== ref) idHit('Unmatched IDTree target ' + ref)
  function parentKey(v, where) {
    if (!validId(v) || parentKeys.has(v) || !parents.has(v))
      numHit(where + ' · invalid, reused or absent key ' + v)
    if (validId(v)) parentKeys.add(v)
  }
  const next = value(root, 'ParentTreeNextKey')
  if (next != null && (!validId(next) || [...parents.keys()].some((k) => k >= next)))
    numHit('Invalid ParentTreeNextKey')
  const roleMap = get(root, 'RoleMap'),
    mappings = roleMap?.entries?.() || []
  const unmapped = rule(
    role,
    'role-end',
    'Custom tags resolve to standard roles',
    '02-001',
    tagged || !!mappings.length,
  )
  const circular = rule(role, 'cycle', 'Acyclic role mappings', '02-003', !!mappings.length)
  const illegal = rule(role, 'remap', 'Standard tags are not remapped', '02-004', !!mappings.length)
  const types = new Set([...mappings.map(([k]) => name(k)), ...nodes.map((n) => name(get(n.d, 'S')))])
  for (const type of types) {
    let r = type
    const visited = new Set()
    if (std.has(type) && raw(roleMap, type)) illegal(type)
    while (r && raw(roleMap, r)) {
      if (visited.has(r)) {
        circular(type)
        break
      }
      if (visited.size > 512) throw Error('Unusually deep role map')
      visited.add(r)
      r = name(get(roleMap, r))
    }
    if (!std.has(r)) unmapped(type)
  }
  const top = nodes.filter((n) => !n.parent)
  test(
    tree,
    'doc-root',
    'Root grouping and nested Document tags',
    'Structure review',
    top.length === 1 && top[0].role === 'Document' && !nodes.some((n) => n.role === 'Document' && n.parent),
    'Review root roles and parentage.',
    tagged,
    'review',
  )
  const unexpected = rule(
    elem,
    'block-in-heading',
    'No block tables or lists inside headings',
    '09-002',
    tagged,
    'Checks common semantic nesting mistakes.',
    'review',
  )
  for (const n of nodes)
    if (['Table', 'L'].includes(n.role))
      for (let p = n.parent; p; p = p.parent) if (/^H\d*$/.test(p.role)) unexpected(loc(n))
  const heading = nodes.filter((n) => /^H[1-9]\d*$/.test(n.role))
  const h1 = heading.filter((n) => n.role === 'H1').length
  test(
    elem,
    'first-heading',
    'First numbered heading is H1',
    '14-002',
    heading[0]?.role === 'H1',
    loc(heading[0]),
    !!heading.length,
  )
  const skipped = rule(elem, 'heading-level', 'No skipped heading levels', '14-003', !!heading.length)
  for (let i = 1; i < heading.length; i++)
    if (+heading[i].role.slice(1) > +heading[i - 1].role.slice(1) + 1)
      skipped(heading[i - 1].role + ' to ' + loc(heading[i]))
  const generic = nodes.filter((n) => n.role === 'H')
  test(
    elem,
    'generic-parent',
    'One generic heading per parent',
    '14-006',
    new Set(generic.map((n) => n.parent)).size === generic.length,
    'Multiple generic headings share a parent.',
    !!generic.length,
  )
  test(
    elem,
    'mix',
    'Consistent heading style',
    '14-007',
    !generic.length || !heading.length,
    'Generic and numbered headings are mixed.',
    !!(generic.length + heading.length),
  )
  const figures = nodes.filter((n) => n.role === 'Figure')
  const missingAlt = rule(alt, 'figure-alt', 'Figure description or replacement', '13-004', !!figures.length)
  const bounds = rule(
    elem,
    'figure-box',
    'Figure bounding box',
    'PAC 3 example',
    !!figures.length,
    'Inspects direct or class Layout attributes.',
    'review',
  )
  const placement = rule(
    elem,
    'figure-placement',
    'Block figure placement',
    'PAC 3 example',
    !!figures.length,
    'A block-level figure may need Placement set to Block.',
    'review',
  )
  for (const f of figures) {
    if (!str(get(f.d, 'Alt')) && !str(get(f.d, 'ActualText'))) missingAlt(loc(f))
    if (list(attribute(f, 'Layout', 'BBox')).length !== 4) bounds(loc(f))
    if (
      ['Document', 'Sect', 'Part', 'Div'].includes(f.parent?.role) &&
      name(attribute(f, 'Layout', 'Placement')) !== 'Block'
    )
      placement(loc(f))
  }
  const badList = rule(
    elem,
    'list',
    'List, item, label and body nesting',
    '09-005',
    nodes.some((n) => ['L', 'LI', 'LBody'].includes(n.role)),
  )
  const note = rule(
    elem,
    'notes',
    'Note IDs present and unique',
    '19-003/004',
    nodes.some((n) => n.role === 'Note'),
  )
  const empty = rule(
    tree,
    'empty',
    'Empty leaf tags outside table cells',
    'Project',
    tagged,
    'Empty TD and TH cells are excluded.',
    'review',
  )
  for (const n of nodes) {
    const roles = n.kids.map((k) => k.role)
    if (
      (n.role === 'L' && (!roles.includes('LI') || roles.some((k) => !['LI', 'Caption'].includes(k)))) ||
      (n.role === 'LI' && (n.parent?.role !== 'L' || !['LBody', 'Lbl,LBody'].includes(roles.join(',')))) ||
      (n.role === 'LBody' && n.parent?.role !== 'LI')
    )
      badList(loc(n))
    if (n.role === 'Note' && (!str(get(n.d, 'ID')) || docIds.get(str(get(n.d, 'ID'))) !== n)) note(loc(n))
    if (!['TH', 'TD'].includes(n.role) && !list(get(n.d, 'K')).length && !str(get(n.d, 'ActualText')))
      empty(loc(n))
  }
  const catalogLang = rule(
    lang,
    'text-lang',
    'Text has an inherited language',
    '11-001',
    true,
    'Only document, marked sequence and structural language inheritance are inspected.',
    'review',
  )
  const alternateLang = rule(
    lang,
    'alt-lang',
    'Language for Alt, E and ActualText',
    '11-002',
    nodes.some((n) => ['Alt', 'ActualText', 'E'].some((k) => raw(n.d, k))),
    'Checks inherited language declarations.',
    'review',
  )
  for (const n of nodes) {
    n.language = str(get(n.d, 'Lang')) || n.parent?.language || dl
    if (!n.language && ['Alt', 'ActualText', 'E'].some((k) => raw(n.d, k))) alternateLang(loc(n))
  }
  const inTag = rule(content, 'artifact-in-tag', 'No artifact inside tagged content', '01-003')
  const inArt = rule(content, 'tag-in-artifact', 'No tagged content inside an artifact', '01-004')
  const uncovered = rule(
    content,
    'coverage',
    'Text and paint operators have owners',
    '01-005',
    true,
    'Top-level text, image, shading and path paint operators.',
  )
  const ids = rule(tree, 'mcid', 'Unique page MCIDs with reachable owners', 'PDF structure')
  const orphan = rule(
    tree,
    'orphan',
    'Reachable tags point to existing marked content',
    'PDF structure',
    tagged,
  )
  const balance = rule(syntax, 'balance', 'Balanced marked content, graphics and text', 'PDF syntax')
  const embed = rule(
    fonts,
    'embedding',
    'Font programs for visible text',
    '31-009',
    true,
    'Rendering mode 3 is excluded from this embedding test.',
  )
  const unicode = rule(
    fonts,
    'nonchar',
    'Suspicious text codes in simple fonts',
    'Mapping review',
    true,
    'Flags nulls, replacement characters and Unicode noncharacters. Verify glyphs with veraPDF.',
    'review',
  )
  const badCmap = rule(
    fonts,
    'cmap',
    'No prohibited values in simple bfchar mappings',
    '31-028/029',
    true,
    'Only direct single-character mappings in ToUnicode bfchar blocks.',
  )
  const pairs = cidPairs(doc)
  if (pairs.length) {
    const mismatch = rule(fonts, 'cid-registry', 'Matching composite font and encoding registries', 'PDF/UA-1 7.21.3.1')
    pairs.forEach(({ compatible }, i) => { if (!compatible) mismatch('Composite font ' + (i + 1)) })
  }
  if (pairs.some(({child}) => raw(get(child, 'FontDescriptor'), 'CIDSet')))
    rule(fonts, 'cid-set', 'Embedded font subset CIDSet needs external verification', 'PDF/UA-1 7.21.4.2',
      'untested', 'Compare the CIDSet to the embedded glyph outlines in veraPDF. The browser preserves the original subset.')
  const glyphs = glyphProbe(rule, stats)
  const visibleFont = new Set(),
    fontSeen = new Set(),
    pageIds = new Set(),
    runs = new Map(),
    details = []
  const unsupported = rule(
    content,
    'layout-analysis',
    'Page text extraction for this report layout',
    'Scope',
    true,
    'Supports horizontal WinAnsi and verified two-byte identity mappings.',
    'review',
  )
  let skippages = false,
    partial = false
  const equal = new Set(['Tj', 'TJ', "'", '"']),
    draw = new Set('Do S s f F f* B B* b b* sh'.split(' '))
  for (const [i, p] of pages.entries()) {
    const where = pageNo(i),
      seq = [],
      stack = []
    const fdict = get(p.node.Resources(), 'Font')
    let font,
      mode = 0,
      bt = false,
      source
    try {
      source = list(get(p.node, 'Contents'))
        .map((r) => decode(ctx.lookup(r)))
        .join('\n')
      for (const { op, args } of operators(source)) {
        if (op === 'BMC' || op === 'BDC') {
          const art = args[0]?.raw === '/Artifact'
          let id, lng
          if (op === 'BDC') {
            const props = args[1]?.items
            if (props) {
              for (let j = 0; j < props.length; j += 2) {
                if (props[j].raw === '/MCID') id = Number(props[j + 1]?.raw)
                if (props[j].raw === '/Lang') lng = props[j + 1]?.raw
              }
            } else {
              const d = get(get(p.node.Resources(), 'Properties'), args[1]?.raw.slice(1))
              if (!d) throw Error('Named marked properties are unresolved.')
              id = value(d, 'MCID')
              lng = str(get(d, 'Lang'))
            }
          }
          if (art && seq.some((m) => m.id != null)) inTag(where)
          if (id != null) {
            const k = key(i, id)
            if (art || seq.some((m) => m.art)) inArt(where + ' · MCID ' + id)
            if (!validId(id) || pageIds.has(k) || !byMC.has(k)) ids(where + ' · MCID ' + id)
            pageIds.add(k)
          }
          seq.push({ id, art, lng })
          if (seq.length > 128) throw Error('Excessive marked-content nesting.')
        } else if (op === 'EMC') {
          if (!seq.pop()) balance(where + ' · unmatched EMC')
        } else if (op === 'BT') {
          if (bt) balance(where + ' · nested BT')
          bt = true
        } else if (op === 'ET') {
          if (!bt) balance(where + ' · unmatched ET')
          bt = false
        } else if (op === 'q') stack.push({ font, mode })
        else if (op === 'Q') {
          if (!stack.length) balance(where + ' · unmatched Q')
          else ({ font, mode } = stack.pop())
        } else if (op === 'Tr') mode = +args[0]?.raw
        else if (op === 'Tf') font = get(fdict, args[0].raw.slice(1))
        else if (equal.has(op) || draw.has(op)) {
          const mc = seq.findLast((m) => m.id != null),
            node = mc && byMC.get(key(i, mc.id))
          if (!seq.some((m) => m.art) && !node) uncovered(where + ' · ' + op)
          if (!equal.has(op)) continue
          stats.textShows++
          if (mode !== 3) stats.visibleTextShows++
          if (!bt) balance(where + ' · text outside BT')
          if (!seq.some((m) => m.art || m.lng) && !(node?.language || dl)) catalogLang(where)
          if (!font) {
            balance(where + ' · unresolved font')
            continue
          }
          glyphs.show(font, args.at(-1), where + ' · MCID ' + (mc?.id ?? 'absent'))
          if (mode !== 3 && !visibleFont.has(font)) {
            visibleFont.add(font)
            const actual = name(get(font, 'Subtype')) === 'Type0' ?
              get(font, 'DescendantFonts')?.lookup?.(0) : font
            const d = get(actual, 'FontDescriptor'), sub = name(get(actual, 'Subtype'))
            if (!['TrueType', 'Type1', 'MMType1', 'CIDFontType2', 'CIDFontType0'].includes(sub)) partial = true
            else if (!['FontFile', 'FontFile2', 'FontFile3'].some((k) => get(d, k) instanceof PDFStream))
              embed(where + ' · ' + name(get(font, 'BaseFont')))
          }
          if (!fontSeen.has(font)) {
            fontSeen.add(font)
            const cmap = get(font, 'ToUnicode')
            if (cmap)
              for (const block of decode(cmap).matchAll(/beginbfchar([\s\S]*?)endbfchar/g))
                for (const item of block[1].matchAll(/<[\da-f]+>\s*<(0000|feff|fffe)>/gi))
                  badCmap(where + ' · ' + item[1])
          }
        }
      }
      if (seq.length || bt || stack.length) balance(where + ' · one or more sequences still open')
    } catch (e) {
      skippages = true
      unsupported(where + ' · ' + e.message)
    }
    try {
      const items = readPage(p, i).runs
      details[i] = items
      for (const t of items) {
        if (t.invisible) stats.ocrRuns++
        if (/[\x00\ufffd-\uffff]/.test(t.text))
          unicode(
            where +
              ' · y ' +
              Math.round(t.y) +
              ' pt · MCID ' +
              (t.old ?? 'absent') +
              ' · U+' +
              t.text
                .match(/[\x00\ufffd-\uffff]/)[0]
                .codePointAt(0)
                .toString(16)
                .toUpperCase()
                .padStart(4, '0'),
          )
        if (t.old == null) continue
        const k = key(i, t.old)
        if (!runs.has(k)) runs.set(k, [])
        runs.get(k).push(t)
      }
    } catch (e) {
      partial = true
      unsupported(where + ' · ' + e.message)
    }
    const pageIndex = value(p.node, 'StructParents')
    if (pageIndex != null || (byMC.size && [...byMC.keys()].some((k) => k.startsWith(i + ':')))) {
      parentKey(pageIndex, where)
      const arr = ctx.lookup(parents.get(pageIndex))
      if (!(arr instanceof PDFArray)) numHit(where + ' · page parent key should reference an array')
      else
        for (const [j, ref] of arr.asArray().entries())
          if (String(ref) !== 'null' && ref !== byMC.get(key(i, j))?.ref)
            numHit(where + ' · stale reverse index at MCID ' + j)
    }
  }
  glyphs.finish(skippages || forms.length)
  stats.markedIds = pageIds.size
  if (!skippages)
    for (const k of byMC.keys())
      if (!pageIds.has(k)) orphan('Page ' + (1 + Number(k.split(':')[0])) + ' · MCID ' + k.split(':')[1])
  const format = detect(details[0] || []),
    known = format !== 'unknown'
  if (!known)
    rule(
      content,
      'template',
      'Template analysis unavailable',
      'Scope',
      'untested',
      'The cover could not be recognized. Use general findings only.',
    )
  if (partial || skippages || forms.length) {
    for (const hit of [
      catalogLang,
      embed,
      unicode,
      badCmap,
      ...(skippages || forms.length ? [balance, inTag, inArt, uncovered, orphan, ids] : []),
    ])
      if (hit.record.status === 'clear') hit.record.status = 'untested'
  }
  rule(
    fonts,
    'glyphs',
    'Other font programs, widths and complete glyph validation',
    '31-011–030',
    'untested',
    'This browser test cannot prove glyph availability. Use the PDF/UA-1 profile in veraPDF.',
  )
  for (let i = nodes.length - 1; i >= 0; i--) {
    const n = nodes[i]
    n.items = n.ids.flatMap((k) => runs.get(k) || []).concat(n.kids.flatMap((k) => k.items))
  }
  const noteNum = rule(
    elem,
    'numbered-list',
    'Numbered report notes declare ListNumbering',
    'Project',
    known && nodes.some((n) => n.role === 'L'),
    'Confirm that the notes are numbered and labels match the source.',
    'review',
  )
  for (const n of nodes)
    if (
      n.role === 'L' &&
      n.items.some((t) => /^\d+\)/.test(t.text.trim())) &&
      !name(attribute(n, 'List', 'ListNumbering'))
    )
      noteNum(loc(n))
  const titleText = rule(
    elem,
    'head-meaning',
    'Headings have text or a text alternative',
    'Project',
    known && heading.length > 0,
    'Check empty headings manually.',
    'review',
  )
  for (const h of heading)
    if (!h.items.some((t) => t.text.trim()) && !str(get(h.d, 'ActualText')) && !str(get(h.d, 'Alt')))
      titleText(loc(h))
  const h1n = heading.find((n) => n.role === 'H1')
  test(elem, 'single-h1', 'Exactly one H1', 'Project', h1 === 1, 'Found ' + h1 + ' H1 tags.', known)
  test(
    elem,
    'h1-text',
    'Cover title belongs to the H1',
    'Project',
    h1n?.items.some((t) => t.page === 0) &&
      /highway\s*bridge\s*program/i.test(h1n.items.map((x) => x.text).join(' ')),
    'Check the main title and page number.',
    known && !!h1n,
    'review',
  )
  // Paper Capture may split 29/30 into separate glyphs. A lone zero
  // remains a candidate dollar value unless the entire fiscal sequence
  // is present and the same year is a header in that physical column.
  function fiscalGlyph(t) {
    if (!t.invisible || t.text.trim() !== '0') return false
    const row = details[t.page].filter(r => r.invisible && Math.abs(r.y - t.y) < 1.5)
      .sort((a,b) => a.x - b.x)
    const chars = row.flatMap(r => Array.from(r.text.trim(), c => ({ c, r })))
    const header = /Prior((?:\d{2}\/\d{2}){2,})BeyondTotal/i.exec(chars.map(x => x.c).join(''))
    if (!header) return false
    const start = header.index + 5, pos = chars.findIndex(x => x.r === t) - start
    if (pos < 0 || pos >= header[1].length) return false
    const years = header[1].match(/\d{2}\/\d{2}/g)
    if (!years.every((y,i) => (+y.slice(0,2)+1)%100 === +y.slice(-2) &&
        (!i || years[i-1].slice(-2) === y.slice(0,2)))) return false
    const col = Math.floor(pos / 5)
    return nodes.some(n => n.role === 'TH' && n.items.map(r => r.text.trim()).join('') === years[col] &&
      Math.abs(n.items[0].x - chars[start+col*5].r.x) < 6)
  }
  const amountCandidates = new Set()
  const money = rule(
    content,
    'amounts',
    'Amounts with thousands separators and zeroes belong to TD cells',
    'Project',
    known && !partial ? true : partial ? 'untested' : false,
    'Candidate financial text outside TD needs inspection. No values are changed.',
    'review',
  )
  for (const t of details.flat())
    if (t?.page > 0 && /^[-+−]?\$?(?:\d{1,3}(,\d{3})+(\.\d+)?|0)$/.test(t.text.trim())) {
      if (fiscalGlyph(t)) continue
      stats.amountRuns++
      amountCandidates.add(t)
      const node = byMC.get(key(t.page, t.old))
      if (!parentOf(node, 'TD'))
        money(pageNo(t.page) + ' · y ' + Math.round(t.y) + ' pt · ' + (node?.role || 'no tag association'))
    }
  let links = 0
  const applies = pages.some((p) => annotations(p).length)
  const tab = rule(settings, 'tabs', 'Structure-based tab order on annotated pages', '28-008/009', applies)
  const linked = rule(elem, 'link-owner', 'Link annotations belong to Link elements', '28-011', applies)
  const own = rule(
    alt,
    'link-contents',
    'Link annotation has its own Contents description',
    '28-012',
    applies,
    'Checked independently of the parent tag’s Alt.',
  )
  const annotDesc = rule(
    alt,
    'annotation-desc',
    'Annotation description via Contents or parent Alt',
    '28-004',
    applies,
  )
  const ptr = rule(tree, 'link-index', 'Link OBJR, page and reverse parent agree', 'PDF structure', applies)
  const text = rule(
    elem,
    'link-text',
    'Link text belongs to its annotation',
    'Project',
    applies && known,
    'Compares the tag’s text position with the link rectangle.',
    'review',
  )
  const address = rule(
    content,
    'url-text',
    'URL-shaped link text matches the target',
    'Project',
    applies && known,
    'Spaces in the extracted URL are ignored. No link is opened.',
    'review',
  )
  const extra = rule(
    elem,
    'other-annotations',
    'Additional annotation types',
    'Scope',
    applies,
    'Only visible links receive full link checks.',
    'review',
  )
  const liveAnn = new Set()
  for (const [i, p] of pages.entries()) {
    let used = false
    const box = p.getCropBox()
    for (const { ref, dict: d } of annotations(p)) {
      const kind = name(get(d, 'Subtype')),
        r = list(get(d, 'Rect')).map((v) => ctx.lookup(v)?.asNumber?.())
      const [x0, y0, x1, y1] = r
      if (
        kind === 'Popup' ||
        value(d, 'F') & 2 ||
        Math.max(x0, x1) < box.x ||
        Math.max(y0, y1) < box.y ||
        Math.min(x0, x1) > box.x + box.width ||
        Math.min(y0, y1) > box.y + box.height
      )
        continue
      used = true
      stats.annotations++
      const tag = objr.get(ref),
        desc = str(get(d, 'Contents')),
        where = pageNo(i) + ' · ' + kind + ' ' + ref
      if (kind !== 'Widget' && !desc && !str(get(tag?.owner?.d, 'Alt'))) annotDesc(where)
      if (kind !== 'Link') {
        extra(where)
        continue
      }
      links++
      if (!desc) own(where)
      if (tag?.owner?.role !== 'Link') linked(where)
      const k = value(d, 'StructParent')
      if (k != null) parentKey(k, where)
      if (
        !tag ||
        !validId(k) ||
        parents.get(k) !== tag.owner.ref ||
        (tag.page && tag.page !== p.ref) ||
        (raw(d, 'P') && raw(d, 'P') !== p.ref) ||
        liveAnn.has(ref)
      )
        ptr(where)
      liveAnn.add(ref)
      const items = tag?.owner?.items?.filter((t) => t.page === i) || []
      if (
        !items.some(
          (t) =>
            t.x < Math.max(x0, x1) &&
            t.x + t.width > Math.min(x0, x1) &&
            p.getHeight() - t.y + t.height * 0.28 >= Math.min(y0, y1) - 1 &&
            p.getHeight() - t.y + t.height * 0.28 <= Math.max(y0, y1) + 1,
        )
      )
        text(where)
      const url = str(get(get(d, 'A'), 'URI')),
        printed = items
          .map((t) => t.text)
          .join('')
          .replace(/\s/g, '')
      if (url && /^https?:\/\//i.test(printed) && url !== printed) {
        // Only tolerate a narrow OCR ambiguity with an independent link label.
        const ocrKey = s => s.replace(/[1Il]/g, 'l')
        if (items.every(t => t.invisible) && ocrKey(printed) === ocrKey(url) &&
            desc && desc !== printed && str(get(tag?.owner?.d, 'Alt')) === desc)
          stats.labelledOcrUrlDifferences++
        let j = 0
        while (j < url.length && url[j] === printed[j]) j++
        address(
          where +
            ' · first difference at character ' +
            (j + 1) +
            ' · text “' +
            (printed[j] ?? 'end') +
            '” versus target “' +
            (url[j] ?? 'end') +
            '”',
        )
      }
    }
    if (used && name(get(p.node, 'Tabs')) !== 'S') tab(pageNo(i))
  }
  for (const [ref, t] of objr)
    if (t.owner.role === 'Link' && !liveAnn.has(ref)) annHit(loc(t.owner) + ' · confirm object ' + ref)
  if (!links) for (const hit of [own, linked, ptr, text, address]) hit.record.status = 'na'
  if (!stats.annotations) for (const hit of [tab, annotDesc, extra]) hit.record.status = 'na'
  if (!forms.length)
    for (const k of parents.keys()) if (!parentKeys.has(k)) numHit('Unused parent index ' + k)
  tables({ nodes, rows, amountCandidates, stats, ctx, attribute, rule, known, elem, loc, str, partial })
  const manual = (g, id, label, basis, note) => rule(g, id, label, basis, 'manual', note)
  manual(
    tree,
    'order',
    'Reading order and heading meaning',
    '09-001–003',
    'Read the structure in order. Match identifiers and descriptions to the funding sections and inspect all page transitions.',
  )
  manual(
    content,
    'semantics',
    'Artifact intent, OCR and color cues',
    '01-001/002 · 04 · 08',
    'Verify all important text, figures, totals, negative signs and labels against the page. Check contrast and color-only meaning.',
  )
  manual(
    elem,
    'relations',
    'Meaning of table associations',
    '15-001/002/005',
    'Check each amount against the printed fiscal year, phase and source. Verify that empty cells and spanning notes are intentional.',
  )
  manual(
    alt,
    'purpose',
    'Link purpose and navigation',
    '28-001',
    'Test keyboard order, spoken link text and destinations in a trusted viewer.',
  )
  rule(
    syntax,
    'boundary',
    'Other features outside the supported test set',
    'Scope',
    'untested',
    'Includes multimedia, scripts, full font validation, forms, alternate language accuracy and complex PDF features. No PAC verdict is produced.',
  )
  checks.sort((a, b) => groups.indexOf(a.group) - groups.indexOf(b.group))
  return {
    version: '0.9.0',
    pac3Executed: false,
    tool: 'PDF Remediator preflight',
    format,
    pages: pages.length,
    tags: nodes.length,
    h1,
    tables: rows.length,
    links,
    stats,
    checks,
  }
}
