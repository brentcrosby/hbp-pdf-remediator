import { get, list, raw } from './streams.js'
import { name } from './document.js'
import { PDFArray } from 'pdf-lib'

// Derive a rectangular occupancy map independently from the serialized table.
// Resolve local explicit IDs first. Never allow a header in another table to
// "repair" an invalid Headers entry or fall back to scope for a broken entry.
export function tables({ nodes, rows: tables, amountCandidates, stats, ctx, attribute, rule, known, elem, loc, str, partial }) {
  const group = ['THead', 'TBody', 'TFoot'],
    cell = ['TH', 'TD']
  const shape = rule(
    elem,
    'table-nesting',
    'Legal row groups, rows and cell parents',
    '09-004',
    nodes.some((n) => ['Table', 'TR', ...cell, ...group].includes(n.role)),
  )
  const apply = !!tables.length
  const check = (id, label, basis, note = '', sev = 'issue') => rule(elem, id, label, basis, apply, note, sev)
  const grid = check(
    'grid',
    'Regular rows after expanding both spans',
    'PAC 3 example',
    'Irregular grids warrant review. Matterhorn 1.1 does not prohibit every irregular table.',
    'review',
  )
  const spans = check('spans', 'Cell spans are positive, bounded and disjoint', 'Grid geometry')
  const scope = check(
    'scope',
    'Header cells have scope or explicit assignments',
    '15-003',
    'An explicit ID must be referenced from this table to substitute for a missing scope.',
  )
  const explicit = check(
    'headers',
    'Explicit Headers point to unique THs in this table',
    'PDF structure',
    'Includes references on other THs as well as TDs.',
  )
  const cycle = check('header-cycle', 'No cycles among explicit headers', 'Association review', '', 'review')
  const lonely = check(
    'no-target',
    'Headers reach at least one data cell',
    'PAC 3 example',
    'Includes transitive paths through other THs. The exact PAC traversal is unpublished.',
    'review',
  )
  const nohead = check(
    'no-header',
    'Data cells have reachable headings',
    'Association review',
    'Scope is inferred only for ordinary top and left headings.',
    'review',
  )
  const indirect = check(
    'via-header',
    'Headers applying only through other headers',
    'Association review',
    'Indirect coverage can be correct, especially for column titles above row labels. Verify how PAC and your screen reader handle it.',
    'review',
  )
  const project = (id, label, note) => rule(elem, id, label, 'Project', apply && known, note, 'review')
  const summary = rule(
    elem,
    'summary',
    'Each table has a Summary attribute',
    'Project',
    apply && known,
    'Check that the summary is meaningful and matches the table.',
  )
  const dimensions = project(
    'dimensions',
    'Financial data has row and fiscal context',
    'Checks whole-dollar amounts and zeroes for row and column associations.',
  )
  const history = rule(elem, 'phase-context', 'Phase records match their funding sources and notes', 'Project',
    apply && known, 'Checks project, phase, source, fiscal column, total and spanning note references in recognized history grids.')
  const aligned = project('fiscal-alignment', 'Amount position agrees with the tagged fiscal column',
    'A position mismatch warrants comparing the printed column, sign and row against the source.')
  stats.phaseRecords = 0
  stats.fiscalPositions = 0
  let histories = 0
  const total = project(
    'totals',
    'Printed row totals compared with components',
    'Data review only. Compare differences with the source, including rounding and OCR. Printed values are preserved. This caution only blocks identification when the optional totals setting is on.',
  )
  const tt = rule(elem, 'tables', 'At least one data table exists', 'Project', known)
  if (!apply) tt('No tagged tables found.')
  for (const n of nodes) {
    const p = n.parent?.role
    if (
      (cell.includes(n.role) && p !== 'TR') ||
      (n.role === 'TR' && !['Table', ...group].includes(p)) ||
      (group.includes(n.role) && p !== 'Table') ||
      (p === 'Table' && !['Caption', 'TR', ...group].includes(n.role)) ||
      (p === 'TR' && !cell.includes(n.role)) ||
      (group.includes(p) && n.role !== 'TR') ||
      (['Table', 'TR', ...group].includes(n.role) && n.ids.length)
    )
      shape(loc(n))
  }
  for (const [ti, t] of tables.entries()) {
    const tag = 'Table ' + (ti + 1) + (t.items.length ? ' · p. ' + (t.items[0].page + 1) : '')
    const rows = t.kids.flatMap((n) =>
      group.includes(n.role) ? n.kids.filter((k) => k.role === 'TR') : n.role === 'TR' ? [n] : [],
    )
    const a = (n, k) => attribute(n, 'Table', k)
    if (!str(a(t, 'Summary'))) summary(tag)
    if (!rows.length) {
      shape(tag + ' · no rows')
      continue
    }
    const occupancy = rows.map(() => []),
      cells = [],
      heads = [],
      ids = new Map()
    stats.rows += rows.length
    let filled = 0
    for (const [r, row] of rows.entries()) {
      let c = 0
      for (const n of row.kids.filter((n) => cell.includes(n.role))) {
        while (occupancy[r][c]) c++
        const where = tag + ' · row ' + (r + 1) + ', col ' + (c + 1)
        let nr = a(n, 'RowSpan')?.asNumber?.() ?? 1,
          nc = a(n, 'ColSpan')?.asNumber?.() ?? 1
        if (
          !Number.isInteger(nr) ||
          !Number.isInteger(nc) ||
          nr <= 0 ||
          nc <= 0 ||
          nr + r > rows.length ||
          nc > 512
        ) {
          spans(where + ' · invalid span')
          nr = nc = 1
        }
        if (nr > 1 || nc > 1) stats.spanningCells++
        if ((filled += nr * nc) > 500000 || c + nc > 1024) throw Error('Table exceeds safe occupancy limits.')
        const isTH = n.role === 'TH',
          id = str(get(n.d, 'ID')),
          def = a(n, 'Headers')
        const entry = {
          r,
          c,
          nr,
          nc,
          n,
          where,
          isTH,
          id,
          scope: name(a(n, 'Scope')),
          explicit: !!def,
          refs: list(def).map((v) => str(ctx.lookup(v))),
          text: n.items
            .map((v) => v.text)
            .join('')
            .trim(),
          parents: new Set(),
        }
        if (def && (!(def instanceof PDFArray) || !entry.refs.length))
          explicit(where + ' · missing or malformed Headers array')
        for (let j = r; j < r + nr; j++)
          for (let k = c; k < c + nc; k++) {
            if (occupancy[j][k]) spans(where + ' · overlap')
            occupancy[j][k] = entry
          }
        if (isTH) {
          stats.headers++
          heads.push(entry)
          if (id) {
            if (ids.has(id)) explicit(where + ' · duplicate header ID')
            ids.set(id, entry)
          }
        } else if (!list(get(n.d, 'K')).length) stats.emptyDataCells++
        cells.push(entry)
        c += nc
      }
    }
    const width = occupancy.reduce((w, r) => Math.max(w, r.length), 0)
    for (const [j, row] of occupancy.entries()) {
      if (!width || row.length !== width || row.includes(undefined))
        grid(tag + ' · row ' + (j + 1) + ' · expected ' + width + ' logical columns')
    }
    if (!heads.length) nohead(tag + ' · no header cells')
    const incoming = new Set(),
      hasData = new Set(),
      direct = new Set()
    const overlap = (a, b, c, d) => a < c + d && c < a + b
    for (const e of cells) {
      if (e.explicit) {
        for (const id of e.refs) {
          stats.explicitHeaderLinks++
          const h = ids.get(id)
          if (!h || h === e || e.parents.has(h)) {
            explicit(e.where + ' · missing, repeated or self reference')
            continue
          }
          e.parents.add(h)
          incoming.add(h)
        }
      } else {
        if (heads.length * cells.length > 15000000) throw Error('Too many inferred table associations.')
        for (const h of heads) {
          if (h === e) continue
          if (
            (['Column', 'Both'].includes(h.scope) && h.r + h.nr <= e.r && overlap(h.c, h.nc, e.c, e.nc)) ||
            (['Row', 'Both'].includes(h.scope) && h.c + h.nc <= e.c && overlap(h.r, h.nr, e.r, e.nr))
          )
            e.parents.add(h)
        }
      }
      if (!e.isTH) {
        if (!e.parents.size) nohead(e.where)
        for (const h of e.parents) direct.add(h)
        if (
          /^[-+−]?\$?\d+(,\d{3})*$/.test(e.text) &&
          !(
            Array.from(e.parents).some((h) => h.r === 0 && h.c === e.c) &&
            Array.from(e.parents).some((h) => h.r > 0)
          )
        )
          dimensions(e.where)
      }
    }
    const seen = new Set(),
      path = new Set()
    function visit(h) {
      if (path.has(h)) {
        cycle(h.where)
        return
      }
      if (seen.has(h)) return
      if (path.size > 128) throw Error('Header chain is too deep.')
      path.add(h)
      for (const p of h.parents) visit(p)
      path.delete(h)
      seen.add(h)
    }
    const pending = [...direct]
    while (pending.length) {
      const h = pending.pop()
      if (hasData.has(h)) continue
      hasData.add(h)
      for (const p of h.parents) pending.push(p)
    }
    for (const h of heads) {
      visit(h)
      if (!['Row', 'Column', 'Both'].includes(h.scope) && !(h.id && incoming.has(h) && !h.scope))
        scope(h.where)
      if (!hasData.has(h)) lonely(h.where)
      else if (!direct.has(h)) indirect(h.where)
    }
    const first = occupancy[0]
    const historyLayout = first.slice(0, 3).map(h => h?.text.toLowerCase().replace(/\s/g, '')).join('|') === 'projid|fundssrc|phase'
    if (historyLayout && width >= 6) {
      histories++
      if (occupancy.some(row => row.length !== width || row.includes(undefined))) {
        history(tag + ' · incomplete history grid')
      } else {
        // A syntactically valid TH reference can still target a different
        // project, phase, record or year. Check the physical TH objects.
        const expect = (cell, required) => {
          if (!cell.explicit || cell.parents.size !== required.length || required.some(h => !cell.parents.has(h)))
            history(cell.where + ' · verify assigned headers against this record')
        }
        let group = [], sources = []
        for (const row of occupancy.slice(1)) {
          if (row[0].isTH) {
            if (group.length && (row[0] !== group[0] || row[2] !== group[1]))
              history(row[0].where + ' · project or phase changed before the notes')
            group = [row[0], row[2]]
            sources.push(row[1])
            if (row[0].r === row[1].r) expect(row[0], [first[0]])
            if (row[2].r === row[1].r) expect(row[2], [first[2]])
            expect(row[1], [first[1], ...group])
            for (let j = 3; j < width; j++) expect(row[j], [first[j], ...group, row[1]])
          } else {
            if (!sources.length || row[0].nc !== width - 2 || !row.at(-2).isTH)
              history(row[0].where + ' · verify note span and total pair')
            // Narrative amounts in a spanning history note have no fiscal
            // column. Its project, phase and source references still must match.
            if (sources.length && row[0].nc === width - 2 && row.at(-2).isTH &&
                /[a-z]{2}/i.test(row[0].text))
              for (const run of row[0].n.items) amountCandidates.delete(run)
            expect(row[0], [...group, ...sources])
            expect(row.at(-2), group)
            expect(row.at(-1), [...group, row.at(-2), first.at(-1)])
            group = []
            sources = []
            stats.phaseRecords++
          }
        }
        if (sources.length) history(tag + ' · history ends without notes and a total')
      }
    }
    if (!partial && known) {
      const fiscal = heads.filter(h => h.r === 0 && h.n.items.length &&
        /^(prior|beyond|total|(?:fy\s*)?\d{2,4}\/\d{2,4})$/i.test(h.text))
      const centers = new Map(fiscal.map(h => [h.c, h.n.items[0].x + h.n.items[0].width / 2]))
      if (centers.size >= 4) for (const e of cells) {
        if (e.isTH || e.nc !== 1 || !centers.has(e.c)) continue
        const runs = e.n.items
        if (!runs.length) continue
        const value = runs.map(t => t.text.trim()).join('')
        const first = runs[0], last = runs.at(-1)
        // A single printed amount can be split into several OCR shows.
        // Require adjacency before checking its combined bounding box.
        const separated = runs.some((t, i) => i && (t.page !== first.page ||
          Math.abs(t.y - first.y) >= 2 || Math.abs(t.x - runs[i-1].x - runs[i-1].width) >= 4))
        if (separated || !/^[-+−]?\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(value)) {
          aligned(e.where + ' · verify the numeric content of this cell')
          continue
        }
        stats.fiscalPositions++
        for (const run of runs) amountCandidates.delete(run)
        const x = (first.x + last.x + last.width) / 2
        const gap = Math.abs(centers.get(e.c) - x)
        if (gap > 40 || Array.from(centers.values()).some(v => Math.abs(v - x) + 4 < gap))
          aligned(e.where + ' · check page ' + (1 + first.page))
      }
    }
    if (
      !partial &&
      /^total:?$/i.test(occupancy[0].at(-1)?.text || '') &&
      /^prior$/i.test(occupancy[0][1]?.text || '')
    ) {
      for (const row of occupancy.slice(1)) {
        if (
          row.length !== width ||
          row.includes(undefined) ||
          row.slice(1).some((v) => v.isTH || v.nc > 1 || v.nr > 1)
        )
          continue
        const isDollar = (x) => /^[-+]?(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(x)
        const amount = (x) => Number(x.replaceAll(',', ''))
        const values = row
            .slice(1, -1)
            .map((x) => x.text)
            .filter(Boolean),
          sum = row.at(-1)
        if (values.length && values.every(isDollar) && isDollar(sum.text)) {
          const d = amount(sum.text) - values.reduce((s, v) => s + amount(v), 0)
          if (d !== 0) total(sum.where + ' · difference ' + (d > 0 ? '+' : '') + d)
        }
      }
    }
  }
  // Count the exact original runs, including split OCR amounts. Aggregate
  // cell counts could mask a misplaced run or count one printed amount twice.
  stats.unmatchedAmountRuns = amountCandidates.size
  if (known && !partial) for (const run of amountCandidates)
    aligned('Page ' + (run.page + 1) + ' · y ' + Math.round(run.y) + ' pt · verify amount and fiscal column')
  if (!stats.explicitHeaderLinks)
    for (const h of [explicit, cycle]) if (h.record.status === 'clear') h.record.status = 'na'
  if (!histories && history.record.status === 'clear') history.record.status = partial ? 'untested' : 'na'
  if (!stats.fiscalPositions && aligned.record.status === 'clear') aligned.record.status = 'untested'
  if (partial)
    for (const h of [total, dimensions, history, aligned]) if (h.record.status === 'clear') h.record.status = 'untested'
}
