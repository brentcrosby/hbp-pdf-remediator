// Reason over original text-show operations. Every leaf in the plan is an
// input object, including links and pagination. No replacement text is drawn.
const node = (role, kids, attrs = {}) => ({ role, kids, ...attrs })
const P = kids => node('P', kids)
const TR = kids => node('TR', kids)
const TH = (kids, scope, attrs) => node('TH', kids, { scope, ...attrs })
const TD = (kids, attrs) => node('TD', kids, attrs)
const words = row => row.map(t => t.text.trim()).join(' ').trim().replace(/\s+/g, ' ')
const key = row => words(row).toLowerCase().replace(/\s+/g, '')
const between = (row, from, to) => row.filter(t => t.x >= from && t.x < to)
const problem = (row, message) => {
  const t = row[0]
  const place = t ? `Page ${1 + t.page}, near ${Math.round(t.y)} pt from the top` : 'Report'
  throw new Error(`${place} — ${message}. Check this section manually.`)
}

// Reimbursement labels, dates, totals and their values can be up to 5 pt
// apart vertically. The next independent text baseline starts at least 10 pt
// later in these templates. Anchor each group to its first baseline.
function lines(items) {
  const result = []
  for (const item of items.slice().sort((a, b) => a.y - b.y)) {
    if (!result.length || item.y - result.at(-1)[0].y > 5.25) result.push([])
    result.at(-1).push(item)
  }
  return result.map(row => row.sort((a, b) => a.x - b.x))
}

const heading = /^(?:phase|fundsource|pe|r\/w|con)summary:?prior/
const region = /^(?:mpo|region(?:al)?|district|county|statewide)(?:summary|totals?):/
const detailTitle = /^phasefundingdetails:?$/
const stamp = /^\d{1,2}\/\d{1,2}\/\d{2,4},?\d{1,2}:\d{2}(am|pm)$/
const amount = /^(?:[-+−]?\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?|\([\d,.]+\))$/
const descriptions = {
  phase: 'Project funding by phase and fiscal year',
  fundsource: 'Project funding by source and fiscal year',
  pe: 'Preliminary engineering funding by source and fiscal year',
  'r/w': 'Right-of-way funding by source and fiscal year',
  con: 'Construction funding by source and fiscal year',
}

// Derive boundaries from printed labels. Values are right aligned. Use their
// left edges within the observed envelope of printable amounts for each label.
// A collision or out-of-band token rejects the table, never an amount.
function grid(row) {
  const start = row.findIndex(t => /^prior$/i.test(t.text.trim()))
  if (start < 0) problem(row, 'missing Prior column')
  const labels = row.slice(start)
  const names = labels.map(t => t.text.trim().toLowerCase())
  if (labels.length < 4 || names.at(-2) !== 'beyond' || names.at(-1) !== 'total' ||
      !names.slice(1, -2).every(s => /^(?:fy\s*)?\d{2,4}\/\d{2,4}$/.test(s)) ||
      new Set(names).size !== names.length ||
      labels.some((t, i) => i && (t.x - labels[i - 1].x < 48 || t.x - labels[i - 1].x > 81))) {
    problem(row, 'unrecognized fiscal-year columns')
  }
  const left = labels[0].x - 32
  const split = line => {
    const fields = labels.map(() => [])
    for (const t of line) {
      if (t.x < left) continue
      const i = labels.findLastIndex(h => t.x >= h.x - 30)
      if (i < 0 || t.x - labels[i].x > 39 || fields[i].length || !amount.test(t.text.trim())) {
        problem(line, 'ambiguous amount or column position')
      }
      // Verify alignment independently against the right edge of each
      // amount. In these templates that edge falls 14–29 pt to the right
      // of the center of the corresponding header. Permit a small margin.
      const offset = t.x + t.width - labels[i].x - labels[i].width / 2
      if (!Number.isFinite(offset) || offset < 4 || offset > 39) {
        problem(line, 'amount does not align with its column heading')
      }
      fields[i].push(t)
    }
    return fields
  }
  return { labels, prefix: row.slice(0, start), left, split }
}

function standard(rows, title, context, summaries, discrepancies) {
  const g = grid(rows[0])
  const label = title || g.prefix
  if (!label.length || (title && g.prefix.length)) problem(rows[0], 'unexpected corner heading')
  const kind = key(label).replace(/summary:?$/, '')
  const description = title ? 'Funding totals by source and fiscal year' : descriptions[kind]
  if (!description) problem(rows[0], 'unrecognized summary')
  // The title is printed in the top-left cell of the project grid. In a
  // regional grid the equivalent "Totals" heading is directly above it.
  const head = [TH([node('H3', label)], 'Column'), ...g.labels.map(t => TH([t], 'Column'))]
  const output = [TR(head)]
  const seen = new Set()
  for (const row of rows.slice(1)) {
    const source = row.filter(t => t.x < g.left)
    const name = key(source)
    if (!name || seen.has(name) || source.some(t => amount.test(t.text.trim())) || /\d{1,3},\d{3}/.test(name)) {
      problem(row, 'missing or ambiguous summary row heading')
    }
    seen.add(name)
    const cells = g.split(row)
    // An OCR error and a legitimate rounding discrepancy can look the
    // same. Flag displayed whole-dollar differences without altering data.
    const printed = group => Number(words(group).replaceAll(',', ''))
    const entries = cells.slice(0, -1).filter(c => c.length).map(printed)
    const total = printed(cells.at(-1))
    if (cells.at(-1).length && entries.length && entries.every(Number.isSafeInteger) &&
        Number.isSafeInteger(total) && entries.reduce((a, b) => a + b) !== total) {
      discrepancies.push(row[0].page + 1)
    }
    output.push(TR([TH(source, 'Row'), ...cells.map(kids => TD(kids))]))
  }
  if (seen.size < 2 || !/^total(?:forallphases)?[:.]?$/.test([...seen].at(-1))) {
    problem(rows[0], 'incomplete summary or missing total row')
  }
  return node('Table', output, summaries ? { summary: description + context + '.' } : {})
}

// A phase may run across multiple physical pages. Keep its printed header
// once. The three leading columns are Proj id, Funds Src and Phase.
function history(row, index, context, summaries) {
  const g = grid(row)
  const prefix = [between(g.prefix, 0, 60), between(g.prefix, 60, 123), between(g.prefix, 123, g.left)]
  if (prefix.map(key).join('|') !== 'projid|fundssrc|phase') problem(row, 'unknown funding history header')
  const id = 'HBP-D' + index
  const cols = [...prefix, ...g.labels.map(t => [t])].map((kids, i) => TH(kids, 'Column', { id: id + '-C' + i }))
  const table = node('Table', [TR(cols)])
  let count = 0
  let phase, projectID
  const add = rows => {
    const main = rows[0]
    const project = between(main, 0, 60)
    const type = between(main, 123, g.left)
    const n = rows.findIndex(r => /^fed\.?reimb\.?rate:/.test(key(r)))
    if (n < 1 || !/^\d+$/.test(key(project)) || !/^(pe|r\/w|con)$/.test(key(type)) ||
        (phase && phase !== key(type))) problem(main, 'unknown phase or missing reimbursement history')
    if (projectID && projectID !== key(project)) problem(main, 'project changed within a single funding history')
    projectID = key(project)
    phase = key(type)
    if (summaries) table.summary = words(type) + ' funding history by source and fiscal year' + context +
      ', with reimbursement rates, changes and totals.'
    const rid = id + '-R' + ++count
    const group = [rid + '-project', rid + '-phase']
    const flags = []
    const sources = []
    for (const [j, row] of rows.slice(0, n).entries()) {
      const src = between(row, 60, 123)
      if (!src.length || src.some(t => amount.test(t.text.trim())) ||
          (j && row.some(t => t.x < 60 || (t.x >= 123 && t.x < g.left)))) {
        problem(row, 'unrecognized funding source or continuation')
      }
      const source = rid + '-source' + j
      const span = n > 1 ? { rowSpan: n } : {}
      const cells = []
      if (!j) cells.push(TH(project, 'Row', { id: group[0], headers: [cols[0].id], ...span }))
      cells.push(TH(src, 'Row', { id: source, headers: [cols[1].id, ...group] }))
      if (!j) cells.push(TH(type, 'Row', { id: group[1], headers: [cols[2].id], ...span }))
      sources.push(source)
      const amounts = g.split(row.filter(t => {
        if (t.x > g.labels.at(-1).x + 30 && /^(new|change)!$/i.test(t.text.trim())) {
          flags.push(t)
          return false
        }
        return true
      }))
      amounts.forEach((kids, i) => cells.push(TD(kids, { headers: [cols[i + 3].id, ...group, source] })))
      table.kids.push(TR(cells))
    }
    // Keep the history in paragraph order within a spanning note cell.
    // The far-right Total: and amount still form a header/data pair.
    const info = rows[n]
    const rate = between(info, 0, 135)
    const total = between(info, 638, 673)
    const value = info.filter(t => t.x >= 673)
    if (!/^total:$/.test(key(total)) || value.length > 1 || (value.length && !amount.test(key(value)))) {
      problem(info, 'uncertain funding history total')
    }
    const notes = [between(info, 135, 638), ...rows.slice(n + 1)]
    const paragraphs = []
    if (flags.length) paragraphs.push(P(flags))
    paragraphs.push(P(rate))
    for (const [i, line] of notes.entries()) {
      if (!line.length) continue
      if (i && (line[0].x < 134 || line[0].x > 165)) problem(line, 'uncertain continuation of history note')
      if (!i || /^\d{1,2}\/\d{1,2}\/\d{2,4}/.test(key(line))) paragraphs.push(P(line))
      else paragraphs.at(-1).kids.push(...line)
    }
    table.kids.push(TR([
      TD(paragraphs, { colSpan: cols.length - 2, headers: [...group, ...sources] }),
      TH(total, 'Row', { id: rid + '-total', headers: group }),
      TD(value, { headers: [cols.at(-1).id, rid + '-total', ...group] })
    ]))
  }
  return { table, add }
}

function cover(rows, out, warnings) {
  const h = rows.find(row => /highwaybridgeprogram$/.test(key(row)))
  if (!h) problem(rows[0] || [], 'main Highway Bridge Program title not found')
  const title = key(h)
  const intro = []
  let date = ''
  let current
  let list
  for (const row of rows) {
    const k = key(row)
    if (row === h) { out.push(node('H1', h)); continue }
    if (stamp.test(k)) { date = k; out.push(P(row)); continue }
    if (/^noteid:/.test(k)) { current = undefined; out.push(P(row)); continue }
    const label = row.findIndex(t => /^\d+\)$/.test(t.text.trim()))
    if (label >= 0) {
      if (label) out.push(node(/^notes:?$/.test(key(row.slice(0, label))) ? 'H2' : 'P', row.slice(0, label)))
      if (!list) { list = node('L', []); out.push(list) }
      current = node('LBody', [])
      list.kids.push(node('LI', [node('Lbl', [row[label]]), current]))
      if (row.length > label + 1) current.kids.push(P(row.slice(label + 1)))
    } else if (current) {
      if (/^https?:/.test(k) || !current.kids.length) current.kids.push(P(row))
      else current.kids.at(-1).kids.push(...row)
    } else if (!list && !date) {
      if (!intro.length) out.push(P(intro))
      intro.push(...row)
    } else {
      out.push(node(/^notes:?$/.test(k) ? 'H2' : 'P', row))
    }
  }
  if (!list) warnings.push('Check cover notes. No separate numbered list labels were detected.')
  if (list?.kids.some(li => !li.kids[1].kids.length)) problem(h, 'a cover note has no body')
  return { title, intro: key(intro), date }
}

export function layout(pages, format, options = {}, warnings = []) {
  if (!['lump', 'line'].includes(format)) throw new Error('Choose a recognized HBP report format.')
  const out = []
  const { running = true, numbers = true, summaries = true } = options
  const lump = format === 'lump'
  const codes = new Set()
  const oddIds = [], discrepancies = [], encoding = []
  let county, agencyHeader, fiscalHeader, context = '', ongoing, details = 0
  let first
  const runningText = (row, redundant, subtype = 'Header') => {
    if (!row.length) return
    out.push(running && redundant ? node('Artifact', row, { subtype }) : P(row))
  }

  // Leave one copy of the agency and report code. Remove timestamps only
  // when the same timestamp was found on the cover.
  function footer(row) {
    if (!row.length) return
    for (const group of [between(row, 0, 290), between(row, 290, 490), between(row, 490, 680)]) {
      const k = key(group)
      const known = /^(caltrans,divisionoflocalassistance|det\d+fl\d+smltxt(?:brf)?)$/.test(k)
      runningText(group, k === first.date || (known && codes.has(k)), 'Footer')
      if (known) codes.add(k)
    }
    const page = row.filter(t => t.x >= 680)
    if (!page.length) return
    // Single-character S and ? are known OCR readings of page numerals.
    const number = /^page(?:\d+(?:of\d+)?|[s?])$/.test(key(page))
    out.push(numbers && number ? node('Artifact', page, { subtype: 'Footer' }) : P(page))
  }

  for (const [index, page] of pages.entries()) {
    if (page.some(t => /[\ufffd-\uffff]/.test(t.text))) encoding.push(index + 1)
    const rows = lines(page)
    const foot = rows.length && rows.at(-1)[0].y > 579 &&
      /(?:caltrans,divisionoflocalassistance|page(?:\d+|[s?])$)/.test(key(rows.at(-1))) ? rows.pop() : []
    if (!index) {
      if (rows.some(r => heading.test(key(r)) || detailTitle.test(key(r)) || region.test(key(r)))) {
        problem(page, 'expected a separate report cover before financial data')
      }
      first = cover(rows, out, warnings)
      footer(foot)
      continue
    }
    // Only exact repetitions of the title and boilerplate are artifacts.
    if (rows.length && rows[0][0].y < 64 && key(rows[0]) === first.title) runningText(rows.shift(), true)
    const intro = []
    while (rows.length && rows[0][0].y < 64) intro.push(...rows.shift())
    runningText(intro, key(intro) === first.intro)
    if (rows.length && /^district:.*county:/.test(key(rows[0]))) {
      const district = rows.shift()
      const k = key(district)
      runningText(district, k === county)
      county = k
    }
    const headers = rows.length && /^responsibleagency/.test(key(rows[0])) ? rows.shift() : []
    const current = headers.length ? key(headers) : ''
    if (!rows.length) problem(page, 'missing report content')

    // In a project block the left label and ID precede the description,
    // although the source file often emits all three in different streams.
    const start = rows.findIndex(row => heading.test(key(row)))
    if (start > 0 && key(rows[start]).startsWith('phasesummary') && !region.test(key(rows[0]))) {
      const description = rows.splice(0, start)
      const line = description[0]
      if (description.some(r => r.some(t => t.x < 57 && /^\d+$/.test(t.text.trim())) ||
          /^fed\.?reimb\.?rate:/.test(key(r)))) problem(line, 'project and history rows overlap')
      const agency = between(line, 0, lump ? 175 : 214)
      const agencyTitle = between(headers, 0, 175)
      const identifier = lump ? between(line, 175, 214) : []
      const identifierTitle = lump ? between(headers, 175, 214) : []
      const label = lump ? headers.filter(t => t.x >= 214) : []
      if (!agency.length || (lump && !/^\d+$/.test(key(identifier)))) problem(line, 'agency or project ID is unclear')
      const yearLabels = lump ? [] : headers.filter(t => t.x >= 175)
      if (yearLabels.length) {
        const expected = key(grid(rows[0].filter(t => t.x < 760)).labels)
        runningText(yearLabels, key(yearLabels) === expected)
        fiscalHeader = expected
      }
      const project = description.findIndex(row => /^fedproj:/.test(key(row)))
      const fed = project >= 0 ? description.splice(project, 1)[0] : []
      const main = description.flat().filter(t => !agency.includes(t) && !identifier.includes(t))
      if (!main.length) problem(line, 'project description is missing')
      out.push(node('H2', [...agencyTitle, ...agency, ...identifierTitle, ...identifier, ...fed]))
      out.push(P([...label, ...main]))
      context = lump ? ' for HBP-ID ' + words(identifier) : fed.length ? ' for ' + words(fed).replace(/^fed\s*proj:\s*/i, '') : ''
      if (lump) {
        // Project numbers in a separate narrow column can continue through
        // several financial rows. Keep them out of the Total column.
        const sidebar = rows[0].find(t => /^project\s*#\s*:?$/i.test(t.text.trim()))
        if (sidebar && sidebar.x > 710) {
          const extra = []
          for (let i = 0; i < rows.length; i++) {
            const side = rows[i].filter(t => t.x >= sidebar.x - 6)
            if (side.length) extra.push(side)
            rows[i] = rows[i].filter(t => t.x < sidebar.x - 6)
          }
          // Sidebar baselines are independent of grid baselines.
          rows.splice(0, rows.length, ...lines(rows.flat()))
          if (extra.some(r => !/^(?:project#:?|i?\d+\(\d+\))$/.test(key(r)))) oddIds.push(index + 1)
          out.push(P(extra.slice(0, 2).flat()))
          for (const number of extra.slice(2)) out.push(P(number))
        }
      }
      ongoing = undefined
    } else if (headers.length) {
      if (!lump && ongoing && /^\d+/.test(key(rows[0])) &&
          fiscalHeader && key(headers.filter(t => t.x >= 175)) !== fiscalHeader) {
        problem(headers, 'fiscal years changed within a funding history')
      }
      runningText(headers, agencyHeader === current)
    }
    if (current) agencyHeader = current

    const isRecord = row => row[0].x < 57 && /^\d+$/.test(row[0].text.trim())
    const isBoundary = row => heading.test(key(row)) || detailTitle.test(key(row)) || region.test(key(row))
    while (rows.length) {
      const row = rows.shift()
      const k = key(row)
      if (region.test(k)) {
        ongoing = undefined
        out.push(node('H2', row))
        context = ' — ' + words(row).replace(/:$/, '')
        if (rows.length && /^numberofprojects:/.test(key(rows[0]))) out.push(P(rows.shift()))
        const title = rows.shift()
        if (!title || !/^(?:totals?|totalcosts?):?$/.test(key(title)) || !rows.length) {
          problem(row, 'unrecognized regional total layout')
        }
        const body = [rows.shift()]
        while (rows.length && !isBoundary(rows[0])) body.push(rows.shift())
        out.push(standard(body, title, context, summaries, discrepancies))
      } else if (heading.test(k)) {
        ongoing = undefined
        const body = [row]
        while (rows.length && !isBoundary(rows[0])) body.push(rows.shift())
        out.push(standard(body, null, context, summaries, discrepancies))
      } else if (!lump && detailTitle.test(k)) {
        if (!rows.length) problem(row, 'missing phase funding columns')
        ongoing = history(rows.shift(), ++details, context, summaries)
        out.push(node('H3', row), ongoing.table)
      } else if (ongoing && isRecord(row)) {
        const record = [row]
        while (rows.length && !isRecord(rows[0]) && !isBoundary(rows[0])) record.push(rows.shift())
        ongoing.add(record)
      } else {
        problem(row, 'unexpected content outside a recognized project, summary or funding history')
      }
    }
    footer(foot)
  }
  if (!out.some(n => n.role === 'Table')) warnings.push('No financial tables recognized. Check that this is a complete HBP report.')
  if (out.some(n => n.role === 'Table' && n.kids.length < 2)) throw new Error('Incomplete funding table. Check the page break and source data.')
  if (oddIds.length) warnings.push('Verify Project # punctuation and grouping on pages ' + oddIds.join(', ') + '. Source text was preserved.')
  if (discrepancies.length) warnings.push(discrepancies.length + ' printed row total(s) differ from the sum of displayed amounts on pages ' +
    [...new Set(discrepancies)].join(', ') + '. Check rounding and OCR. All source figures were retained.')
  if (encoding.length) warnings.push('Check character encoding on page(s) ' + encoding.join(', ') +
    '. The source contains an unmapped character or Unicode noncharacter.')
  if (details) warnings.push('Check ' + details + ' Phase Funding Details section(s), especially row spans, dates, reimbursement rates, record totals and page breaks.')
  return out
}
