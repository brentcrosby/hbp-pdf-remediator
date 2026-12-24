// Layout objects are a repair plan. An old element can be retained only when
// its exact set of text-show operations agrees with that plan.
import { PDFRef, PDFString, PDFDict } from 'pdf-lib'
import { N, get, raw, list, operators, decode } from './streams.js'
import { annotations, drop, key, name, str, value } from './document.js'
const isHeading = (r) => /^H[1-6]$/.test(r)
const span = (role, kids, props) => ({ role, kids, ...props })
const signature = (items) =>
  items
    .map((t) => t.uid)
    .sort((a, b) => a - b)
    .join(',')
const tagAttrs = (ctx, d) =>
  list(get(d, 'A'))
    .map((r) => ctx.lookup(r))
    .filter((o) => o instanceof PDFDict)
const tableAttrs = (ctx, d) => tagAttrs(ctx, d).find((o) => name(get(o, 'O')) === 'Table')
export const oldSummary = (ctx, d) => name(get(tableAttrs(ctx, d), 'Summary'))?.trim()
const empty = (o) => !o.kids.length
const linkLabel = (uri, fallback) =>
  /local-assistance-contacts/i.test(uri)
    ? 'Local Assistance contacts'
    : /hbp-listings|hbp_fstip/i.test(uri)
      ? 'Highway Bridge Program project listings'
      : fallback
function usefulSummary(doc, s) {
  return (
    s &&
    s.length >= 15 &&
    s.toLowerCase() !== doc.getTitle()?.trim().toLowerCase() &&
    !/^(?:dist(?:rict)?\s*\d+|table\s*\d*$|summary$)/i.test(s)
  )
}
function annotateLinks(doc, parsed, plan, tree, options, report) {
  const links = []
  for (const [i, p] of doc.getPages().entries()) {
    for (const { ref, dict } of annotations(p)) {
      const rect = list(get(dict, 'Rect')).map((t) => doc.context.lookup(t)?.asNumber())
      const [x0, y0, x1, y1] = rect
      if (rect.length !== 4 || !rect.every(Number.isFinite))
        throw Error('Invalid link rectangle on page ' + (i + 1))
      const uri = name(get(get(dict, 'A'), 'URI'))
      const old = tree.ann.get(String(ref))
      const matches = parsed[i].runs.filter((t) => {
        const y = parsed[i].height - t.y + t.height * 0.28
        return (
          t.x < Math.max(x0, x1) - 0.2 &&
          t.x + t.width > Math.min(x0, x1) + 0.2 &&
          y >= Math.min(y0, y1) - 1 &&
          y <= Math.max(y0, y1) + 1
        )
      })
      const label = linkLabel(
        uri,
        name(get(dict, 'Contents')) ||
          matches
            .map((m) => m.text)
            .join('')
            .trim() ||
          uri
      )
      if (!options.links && !old) {
        drop(dict, 'StructParent')
        continue
      }
      if (!matches.length || matches.some((t) => t.link) || !label)
        throw Error(
          'Page ' +
            (i + 1) +
            ' has a link without an unambiguous text range. Review its rectangle in Acrobat.'
        )
      const link = span('Link', matches, { annotation: { ref, dict, page: i }, label })
      for (const t of matches) t.link = link
      links.push(link)
      if (options.links) report.links++
    }
  }
  function visit(node) {
    const kids = []
    for (const t of node.kids) {
      if (t.role) visit(t)
      if (!t.link) kids.push(t)
      else if (!t.link.inserted) {
        if (node.role === 'Artifact' || t.link.kids.some((x) => !node.kids.includes(x)))
          throw Error('A link crosses multiple semantic regions. Check its text manually.')
        t.link.inserted = true
        kids.push(t.link)
      }
    }
    node.kids = kids
  }
  for (const section of plan) visit(section)
  if (links.some((l) => !l.inserted)) throw Error('One or more annotations could not be associated.')
}
function indexOld(parsed, tree, report) {
  const candidates = new Map()
  let uid = 0
  for (const page of parsed)
    for (const t of page.runs) {
      t.uid = uid++
      const old = tree.byMC.get(key(t.page, t.old))
      if (!old && tree.root) report.unassociatedInputRuns++
      for (let n = old; n; n = n.parent) (n.items ??= []).push(t)
    }
  for (const n of tree.nodes) {
    if (!n.items?.length || !(n.ref instanceof PDFRef)) continue
    const s = signature(n.items)
    if (!candidates.has(s)) candidates.set(s, [])
    candidates.get(s).push(n)
  }
  return candidates
}
function reconcile(doc, plan, tree, candidates, options, report) {
  const ctx = doc.context,
    used = new Set(),
    nodes = []
  const main = span(
    'Document',
    plan.filter((n) => n.role !== 'Artifact')
  )
  function collect(n) {
    n.items = n.kids.flatMap((k) => (k.role ? collect(k) : [k]))
    return n.items
  }
  collect(main)
  const headings = []
  function adopt(n, parent, index) {
    const same = (candidates.get(signature(n.items)) || []).filter((c) => !used.has(c))
    let old = same.find((c) => c.role === n.role)
    if (n === main) old = tree.nodes.find((c) => c.role === 'Document' && !c.parent && c.ref)
    if (!old && ['TD', 'TH'].includes(n.role)) old = same.find((c) => ['TD', 'TH'].includes(c.role))
    if (!old && n.role === 'TD' && empty(n)) {
      const available = (c) =>
        c?.ref &&
        c.role === 'TD' &&
        !c.items?.length &&
        !used.has(c) &&
        !raw(c.d, 'Alt') &&
        !raw(c.d, 'ActualText')
      const cell = parent.old?.kids[index]
      old = available(cell)
        ? cell
        : parent.old?.kids.find((c) => available(c) && !raw(c.d, 'A') && !raw(c.d, 'C'))
    }
    if (!old && ['P', 'TH', 'TD', 'Lbl', 'LBody', 'H1', 'H2', 'H3'].includes(n.role))
      old = same.find(
        (c) =>
          ['P', 'Span', 'H', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'TH', 'TD', 'Lbl', 'LBody'].includes(
            c.role
          ) && !c.kids.length
      )
    if (!options.headings && isHeading(n.role) && n.role !== 'H1')
      n.role = isHeading(old?.role) && old.role !== 'H1' ? old.role : 'P'
    if (isHeading(n.role)) {
      if (!options.headings && n.role === 'H3' && !headings.some((x) => x.role === 'H2')) n.role = 'P'
      if (isHeading(n.role)) headings.push(n)
    }
    if (old) {
      used.add(old)
      n.old = old
      n.ref = old.ref
      n.d = old.d
      if (n.role === old.role) report.reusedTags++
      else report.retypedTags++
    } else {
      n.d = ctx.obj({})
      n.ref = ctx.register(n.d)
      if (n.role === 'TD' && empty(n)) report.emptyCells++
    }
    if (n.scope && name(get(tableAttrs(ctx, n.d), 'Scope')) !== n.scope) report.scopes++
    if (n.role === 'Table') {
      const summary = oldSummary(ctx, n.d)
      if (options.summaryTitle) {
        n.summary = options.summaryTitle
        if (summary !== n.summary) report.summaries++
      } else if (usefulSummary(doc, summary)) n.summary = summary
      else if (n.summary) report.summaries++
      else if (summary) n.summary = summary
      report.tables++
    }
    if (old?.role !== n.role && isHeading(n.role)) report.headingChanges++
    n.parent = parent
    nodes.push(n)
    // Keep existing paragraph or inline wrappers within a repaired cell if
    // they exactly cover its contents. Preserve the actual indirect object.
    if (
      n.items.length &&
      ['TH', 'TD', 'P', 'H1', 'H2', 'H3', 'LBody', 'Lbl'].includes(n.role) &&
      !n.kids.some((c) => c.role)
    ) {
      const child = same.find(
        (c) =>
          !used.has(c) &&
          (c.role === 'Span' || (c.role === 'P' && ['TH', 'TD', 'LBody'].includes(n.role))) &&
          !c.kids.length
      )
      if (child) {
        const wrap = span(child.role, n.kids, { items: n.items })
        n.kids = [wrap]
      }
    }
    for (const [i, k] of n.kids.entries()) {
      if (k.role) adopt(k, n, i)
      else {
        if (k.owner) throw Error('A text run has multiple owners.')
        k.owner = n
        k.pos = i
      }
    }
  }
  adopt(main)
  for (const n of plan.filter((n) => n.role === 'Artifact'))
    for (const t of n.kids) {
      if (t.owner || t.role) throw Error('Mixed artifact and semantic content.')
      t.owner = n
    }
  for (const n of tree.nodes) if (isHeading(n.role) && !used.has(n)) report.headingChanges++
  if (!options.order) {
    const rank = (n) =>
      n.old?.index ?? tree.byMC.get(key(n.items[0]?.page, n.items[0]?.old))?.index ?? n.items[0]?.uid
    const title = main.kids.find((n) => n.role === 'H1')
    main.kids.sort((a, b) =>
      a === title ? -1 : b === title ? 1 : a.items[0].page - b.items[0].page || rank(a) - rank(b)
    )
  }
  report.h1 = headings.filter((n) => n.role === 'H1').length
  if (report.h1 !== 1 || headings[0]?.role !== 'H1') throw Error('Could not identify a single main heading.')
  report.outputTags = nodes.length
  return { main, nodes, headings }
}
function allocate(page, tree, report) {
  const groups = [],
    parents = [],
    reserved = new Set()
  let prev
  for (const t of page.runs) {
    if (!t.owner) throw Error('A text operation was left outside the structure. Export stopped.')
    const art = t.owner.role === 'Artifact'
    if (
      prev &&
      t.block === prev.block &&
      t.owner === prev.owner &&
      (art || t.pos === prev.pos + 1) &&
      (art || t.old === prev.old)
    ) {
      t.group = prev.group
      t.group.last = t
    } else {
      t.group = { first: t, last: t, art }
      groups.push(t.group)
      if (art) report.artifacts++
    }
    prev = t
  }
  // Prefer original page-local MCID values, then allocate unused holes.
  for (const g of groups) {
    const t = g.first
    if (g.art || !Number.isInteger(t.old) || t.old < 0 || t.old > page.runs.length * 3 || reserved.has(t.old))
      continue
    if (tree.byMC.get(key(t.page, t.old)) !== t.owner.old || !t.owner.old) continue
    g.id = t.old
    reserved.add(g.id)
    report.retainedMCIDs++
  }
  let next = 0
  for (const g of groups)
    if (!g.art) {
      if (g.id == null) {
        while (reserved.has(next)) next++
        g.id = next++
      }
      while (parents.length <= g.id) parents.push(null)
      parents[g.id] = g.first.owner.ref
    }
  return parents
}
// Acrobat Paper Capture sometimes keeps the scan and its previous invisible
// text together inside a static page-sized form. This narrow case is a
// background only when a separate, page-level OCR layer was actually read.
// Never traverse into a form to re-tag its hidden duplicate.
function scanBackground(obj, page) {
  const d = obj.dict
  const numbers = key => list(get(d, key)).map(x => d.context.lookup(x)?.asNumber?.())
  if (numbers('BBox').join() !== '0,0,792,612' ||
    (raw(d, 'Matrix') && numbers('Matrix').join() !== '1,0,0,1,0,0') ||
    raw(d, 'Group') || raw(d, 'OC') || raw(d, 'StructParents')) return false
  let invisible = false, images = 0, text = 0, marks = 0, transform
  const stack = []
  for (const {op, args} of operators(decode(obj))) {
    if (op === 'q') stack.push([invisible, transform])
    else if (op === 'Q') {
      if (!stack.length) return false
      ;[invisible, transform] = stack.pop()
    } else if (op === 'cm') {
      // Old scan backgrounds sometimes contain clipped outlines after
      // the image. Allow nonpainting paths but never another image under
      // an unverified chain of transforms.
      if (transform && !images) return false
      transform = transform ? [] : args.map(x => Number(x.raw))
    } else if (op === 'Do') {
      const image = get(get(get(d, 'Resources'), 'XObject'), args[0].raw.slice(1))
      if (name(get(image?.dict, 'Subtype')) !== 'Image' || !transform) return false
      const [a,b,c,h,x,y] = transform
      if (b || c) return false
      if (Math.abs(a-792) <= 2 && Math.abs(h-612) <= 2 && Math.abs(x)+Math.abs(y) <= 2) images++
      else if (!(a > 0 && a < 80 && h > 0 && h < 30 && page.runs.some(r =>
        r.invisible && /^(new|change)!$/i.test(r.text.trim()) &&
        r.x >= x && r.x < x+a && page.height-r.y >= y && page.height-r.y < y+h))) return false
    } else if (op === 'Tr') invisible = +args[0].raw === 3
    else if (['Tj','TJ',"'",'"'].includes(op)) {
      if (!invisible) return false
      text++
    } else if (op === 'BDC') {
      const tag = args[0]?.raw, fields = args[1]?.items
      if (!fields || fields.some(a => ['/MCID','/ActualText','/Alt','/OC'].includes(a.raw))) return false
      if (tag === '/Artifact') {
        if (fields.some((a,i) => !(i%2) && !['/BBox','/Type','/Attached','/Subtype'].includes(a.raw))) return false
      } else if (tag !== '/Suspect' && (fields.length ||
        !['/P','/H','/LBody','/Lbl','/Link','/ExtraCharSpan','/Figure'].includes(tag))) return false
      marks++
    } else if (op === 'BMC' && args[0]?.raw === '/Artifact') marks++
    else if (op === 'EMC') { if (!marks--) return false }
    else if (images && ['m','l','c','h','n','re','W'].includes(op)) continue
    else if (!'TL BT ET Tc Tw Ts Tz Tf Tm Td TD T*'.split(' ').includes(op)) return false
  }
  return !stack.length && !marks && images === 1 && text > 0
}

function checkDrawing(t, page, resources) {
  if (t.op === 'Do') {
    const [a, b, c, d, x, y] = t.matrix
    const scan =
      page.runs.length > 12 &&
      page.runs.every((r) => r.invisible) &&
      a > page.width * 0.98 &&
      d > page.height * 0.98 &&
      Math.abs(x) + Math.abs(y) < 3 &&
      !b &&
      !c
    const flag = page.runs.some(
      (r) =>
        r.invisible &&
        /^(change|new)!$/i.test(r.text.trim()) &&
        r.x >= x &&
        r.x < x + a &&
        page.height - r.y >= y &&
        page.height - r.y <= y + d
    )
    const obj = get(get(resources, 'XObject'), t.name?.slice(1))
    if (name(get(obj?.dict, 'Subtype')) === 'Form') {
      return page.runs.length > 12 && page.runs.every(r => r.invisible) &&
        t.matrix.join() === '1,0,0,1,0,0' && scanBackground(obj, page)
    }
    return name(get(obj?.dict, 'Subtype')) === 'Image' && (scan || flag)
  }
  // FileMaker paths can stroke the outer rectangle and the horizontal /
  // vertical grid lines together. Do not accept arbitrary painted graphics.
  if (/\bre\b/.test(t.path)) {
    const ops = [...operators(t.path)]
    if (ops[0].op !== 're' || ops.at(-1).op !== t.op) return false
    const [x,y,w,h] = ops[0].args.map(a => Number(a.raw))
    if (![x,y,w,h].every(Number.isFinite) || w <= 0 || h <= 0) return false
    if (t.op === 'f' || t.op === 'f*') return ops.length === 2 && w <= 160 && h <= 22
    if (t.op !== 'S' || w < 400 || w > 792 || h > 180 || ops.length % 2) return false
    for (let i = 1; i < ops.length - 1; i += 2) {
      if (ops[i].op !== 'm' || ops[i+1].op !== 'l') return false
      const [a,b] = ops[i].args.map(n => Number(n.raw))
      const [c,d] = ops[i+1].args.map(n => Number(n.raw))
      if (a !== c && b !== d) return false
    }
    return true
  }
  // Only rule lines and small rectangular backgrounds are expected.
  if (t.op === 'S' && /^\s*[-.\d]+ [-.\d]+ m\s+[-.\d]+ [-.\d]+ l\s+S$/.test(t.path)) return true
  const coords = Array.from(t.path.matchAll(/([-.\d]+)\s+([-.\d]+)\s+[ml]/g))
  return (
    ['f*', 'f'].includes(t.op) &&
    coords.length === 5 &&
    new Set(coords.map((c) => c[1])).size === 2 &&
    new Set(coords.map((c) => c[2])).size === 2 &&
    coords.every((c) => Math.abs(+c[1]) <= 160 && Math.abs(+c[2]) <= 22)
  )
}
function markPage(doc, p, page, options, report) {
  for (const t of page.paint) {
    if (!checkDrawing(t, page, p.node.Resources()))
      throw Error(
        'Page ' + (t.page + 1) + ' contains an unexpected image or drawing. Review it for alternative text.'
      )
    if (options.decorative) report.artifacts++
  }
  const b = page.render((t, cmd) => {
    if (!t.group) return options.decorative ? '/Artifact << /Type /Layout >> BDC\n' + cmd + '\nEMC' : cmd
    const g = t.group
    const begin = g.art
      ? t.owner.subtype === 'Layout' ? '/Artifact << /Type /Layout >> BDC'
        : '/Artifact << /Type /Pagination /Subtype /' + t.owner.subtype + ' >> BDC'
      : '/' + t.owner.role + ' << /MCID ' + g.id + ' >> BDC'
    return (g.first === t ? begin + '\n' : '') + cmd + (g.last === t ? '\nEMC' : '')
  })
  p.node.set(N('Contents'), doc.context.register(doc.context.flateStream(b)))
  p.node.set(N('Tabs'), N('S'))
}
// A reused element ID does not mean the old row/column geometry survived.
// Compare the actual cell order and both spans before rewriting attributes.
function gridChanged(ctx, table) {
  if (!table.old) return true
  const rows = table.old.kids.flatMap((row) =>
    ['THead', 'TBody', 'TFoot'].includes(row.role) ? row.kids : row.role === 'TR' ? [row] : []
  )
  return rows.length !== table.kids.length || table.kids.some((row, i) =>
    row.old !== rows[i] ||
    row.kids.length !== rows[i].kids.length ||
    row.kids.some((cell, j) => {
      if (!cell.old || cell.old !== rows[i].kids[j]) return true
      const a = tableAttrs(ctx, cell.old.d)
      return (value(a, 'ColSpan') ?? 1) !== (cell.colSpan ?? 1) ||
        (value(a, 'RowSpan') ?? 1) !== (cell.rowSpan ?? 1)
    })
  )
}
function setAttributes(ctx, n, report) {
  const attrs = []
  const oldCell = ['TH', 'TD'].includes(n.old?.role)
  const cell = ['TH', 'TD'].includes(n.role)
  const replaced = oldCell && (!cell || n.parent?.parent?.changedGrid)
  let removed = 0
  for (const a of tagAttrs(ctx, n.d)) {
    const owner = name(get(a, 'O'))
    if (owner === 'Table' || owner === 'List') continue
    const stale = []
    if (owner === 'ADBE_Table') {
      if (replaced) stale.push('ADBE_Confidence')
      if (n.changedGrid) stale.push('ADBE_TableClass', 'ADBE_TableProcess')
    }
    if (owner === 'Layout' && replaced) {
      stale.push('ADBE_BBox', 'ADBE_MinWidth')
      // A retyped paragraph or list label cannot inherit cell-only layout.
      // Preserve standard text and border styling, including valid LineHeight
      // and BorderColor values rejected by some structure viewers.
      if (!cell) stale.push('Width', 'Height', 'BlockAlign', 'InlineAlign', 'TBorderStyle', 'TPadding')
    }
    const present = stale.filter((k) => raw(a, k) !== undefined)
    if (!present.length) {
      attrs.push(a)
      continue
    }
    // Attribute dictionaries may be shared with unrelated elements.
    const kept = a.clone()
    drop(kept, ...present)
    removed += present.length
    if (kept.keys().length > 1) attrs.push(kept)
  }
  if (removed) {
    report.staleAttributesRemoved += removed
    report.tagsWithAttributeRepairs++
  }
  const table = { O: 'Table' }
  if (n.id) n.d.set(N('ID'), PDFString.of(n.id))
  if (n.rowSpan) table.RowSpan = n.rowSpan
  if (n.colSpan) table.ColSpan = n.colSpan
  if (n.scope) table.Scope = n.scope
  if (n.headers) table.Headers = n.headers.map((x) => PDFString.of(x))
  if (n.summary) table.Summary = str(n.summary)
  if (Object.keys(table).length > 1) attrs.push(ctx.obj(table))
  if (n.role === 'L') attrs.push(ctx.obj({ O: 'List', ListNumbering: 'Decimal' }))
  if (attrs.length) n.d.set(N('A'), attrs.length === 1 ? attrs[0] : ctx.obj(attrs))
  else drop(n.d, 'A')
}
function makeTree(ctx, entries, named = false) {
  const val = named ? 'Names' : 'Nums'
  if (named) entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  const groups = []
  for (let i = 0; i < entries.length; i += 48) {
    const chunk = entries.slice(i, i + 48).map(([k, v]) => [named ? PDFString.of(k) : k, v])
    const leaf = ctx.obj({ [val]: chunk.flat() })
    if (entries.length <= 48) return ctx.register(leaf)
    leaf.set(N('Limits'), ctx.obj([chunk[0][0], chunk.at(-1)[0]]))
    groups.push(ctx.register(leaf))
  }
  return ctx.register(ctx.obj({ Kids: groups }))
}
function bookmarks(doc, headings, report) {
  if (doc.getPageCount() < 21) return
  if (get(doc.catalog, 'Outlines')) {
    report.manual.push(
      'Check the existing bookmarks for useful names and excessive nesting. Original destinations were kept.'
    )
    return
  }
  const ctx = doc.context
  const parent = ctx.obj({ Type: 'Outlines' }),
    ref = ctx.register(parent)
  const entries = headings
    .filter((h) => h.role === 'H1' || h.role === 'H2')
    .map((n) => {
      const t = n.items[0],
        title = n.items
          .map((x) => x.text.trim())
          .join(' ')
          .trim()
      return ctx.register(
        ctx.obj({
          Title: str(title),
          Parent: ref,
          Dest: [doc.getPage(t.page).ref, 'XYZ', null, doc.getPage(t.page).getHeight() - t.y + 20, null]
        })
      )
    })
  entries.forEach((r, i) => {
    if (i) ctx.lookup(r).set(N('Prev'), entries[i - 1])
    if (i + 1 < entries.length) ctx.lookup(r).set(N('Next'), entries[i + 1])
  })
  parent.set(N('First'), entries[0])
  parent.set(N('Last'), entries.at(-1))
  parent.set(N('Count'), ctx.obj(entries.length))
  doc.catalog.set(N('Outlines'), ref)
}
export function writeStructure(doc, parsed, plan, tree, options, report) {
  const ctx = doc.context,
    pages = doc.getPages()
  const candidates = indexOld(parsed, tree, report)
  annotateLinks(doc, parsed, plan, tree, options, report)
  const { main, nodes, headings } = reconcile(doc, plan, tree, candidates, options, report)
  report.staleAttributesRemoved = 0
  report.tagsWithAttributeRepairs = 0
  for (const n of nodes) if (n.role === 'Table') n.changedGrid = gridChanged(ctx, n)
  const root = tree.root || ctx.obj({ Type: 'StructTreeRoot' }),
    rootRef = ctx.getObjectRef(root) || ctx.register(root)
  const parents = [],
    ids = []
  // Remove private struct references which can keep superseded tags alive.
  for (const [, d] of ctx.enumerateIndirectObjects()) if (d instanceof PDFDict && raw(d, 'SE')) drop(d, 'SE')
  for (const [i, p] of pages.entries()) {
    const refs = allocate(parsed[i], tree, report)
    parents.push([i, ctx.register(ctx.obj(refs))])
    p.node.set(N('StructParents'), ctx.obj(i))
    markPage(doc, p, parsed[i], options, report)
  }
  for (const n of nodes) {
    const d = n.d
    drop(d, 'ID', 'C', 'Pg', 'Ref', 'R', 'ADBE_FT', 'NS', 'Phoneme', 'PhoneticAlphabet')
    d.set(N('Type'), N('StructElem'))
    d.set(N('S'), N(n.role))
    d.set(N('P'), n.parent?.ref || rootRef)
    if (n.id) ids.push([n.id, n.ref])
    if (n.items.length && n.items[0].page === n.items.at(-1).page) d.set(N('Pg'), pages[n.items[0].page].ref)
    setAttributes(ctx, n, report)
    const kids = []
    for (const k of n.kids) {
      if (k.role) kids.push(k.ref)
      else if (k.group.first === k)
        kids.push(ctx.obj({ Type: 'MCR', Pg: pages[k.page].ref, MCID: k.group.id }))
    }
    if (n.annotation) {
      const { page, ref, dict } = n.annotation
      const id = parents.length
      parents.push([id, n.ref])
      dict.set(N('StructParent'), ctx.obj(id))
      dict.set(N('P'), pages[page].ref)
      if (options.links) {
        dict.set(N('Contents'), str(n.label))
        d.set(N('Alt'), str(n.label))
      }
      kids.push(ctx.obj({ Type: 'OBJR', Pg: pages[page].ref, Obj: ref }))
    }
    if (kids.length) d.set(N('K'), ctx.obj(kids))
    else drop(d, 'K')
  }
  drop(root, 'ClassMap', 'RoleMap', 'IDTree', 'Namespaces')
  root.set(N('K'), main.ref)
  root.set(N('ParentTree'), makeTree(ctx, parents))
  root.set(N('ParentTreeNextKey'), ctx.obj(parents.length))
  if (ids.length) root.set(N('IDTree'), makeTree(ctx, ids, true))
  doc.catalog.set(N('StructTreeRoot'), rootRef)
  doc.catalog.set(N('MarkInfo'), ctx.obj({ Marked: true }))
  if (options.metadata) bookmarks(doc, headings, report)
  return headings[0].items
    .map((t) => t.text.trim())
    .join(' ')
    .trim()
}

// Narrow pass used only when reconstruction is disabled. Never detach a
// subtree or fabricate cell semantics if the original grid must stay intact.
export function preserveStructure(doc, parsed, plan, tree, options, report) {
  const ctx = doc.context
  indexOld(parsed, tree, report)
  const title = plan.find((n) => n.role === 'H1')
  const nodes = tree.nodes
  const rootHeading = nodes.find(
    (n) =>
      n.items &&
      signature(n.items) === signature(title.kids) &&
      !['Document', 'Part', 'Sect', 'Table', 'TR', 'TH', 'TD'].includes(n.role)
  )
  if (!rootHeading)
    throw Error(
      'The main title is not isolated in the existing tree. Enable reconstruction to associate it safely.'
    )
  let level = 0
  const tables = plan.filter((n) => n.role === 'Table')
  const signatures = new Map()
  function collect(n) {
    return n.kids.flatMap((t) => (t.role ? collect(t) : [t]))
  }
  for (const t of tables) signatures.set(signature(collect(t)), t)
  const matched = new Set()
  for (const n of nodes) {
    const role = n.role
    let desired = role
    if (n === rootHeading) desired = 'H1'
    else if (role === 'H1') desired = 'P'
    else if (options.headings && isHeading(role) && +role.slice(1) > level + 1)
      desired = level ? 'H' + (level + 1) : 'P'
    if (desired !== role) {
      n.d.set(N('S'), N(desired))
      report.headingChanges++
      report.retypedTags++
    }
    if (isHeading(desired)) level = +desired.slice(1)
    if (desired === 'H1') report.h1++
    if (role === 'Table' && (options.summaryTitle || n.items?.length)) {
      const table = signatures.get(signature(n.items || []))
      if (table) matched.add(table)
      const previous = oldSummary(ctx, n.d)
      const summary = options.summaryTitle || table?.summary
      if (options.summaries && summary && (options.summaryTitle ? previous !== summary : !usefulSummary(doc, previous))) {
        const attrs = tagAttrs(ctx, n.d)
        const original = tableAttrs(ctx, n.d)
        const updated = original?.clone() || ctx.obj({ O: 'Table' })
        updated.set(N('Summary'), str(summary))
        n.d.set(N('A'), ctx.obj([...attrs.filter((a) => a !== original), updated]))
        report.summaries++
      }
    }
  }
  report.outputTags = nodes.length
  report.reusedTags = nodes.length - report.retypedTags
  report.retainedMCIDs = tree.byMC.size
  if (options.links) {
    for (const p of doc.getPages()) {
      p.node.set(N('Tabs'), N('S'))
      for (const { ref, dict } of annotations(p)) {
        const link = tree.ann.get(String(ref)),
          uri = name(get(get(dict, 'A'), 'URI'))
        if (link?.role !== 'Link' || !link.items?.length || !uri) {
          report.warnings.push(
            'An annotation lacks a reliable existing association. Review the link manually.'
          )
          continue
        }
        const label = linkLabel(uri, name(get(dict, 'Contents')) || uri)
        dict.set(N('Contents'), str(label))
        link.d.set(N('Alt'), str(label))
        report.links++
      }
    }
  }
  report.limited = true
  report.warnings.push(
    'Original structure retained. ' +
      matched.size +
      ' of ' +
      tables.length +
      ' recognized grids match entire existing tables. Tables, reading order, artifacts and content references were not rebuilt. Verify all tables and associations in Acrobat.'
  )
  return title.kids.map((t) => t.text.trim()).join(' ')
}
