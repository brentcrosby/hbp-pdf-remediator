import test from 'node:test'
import assert from 'node:assert/strict'
import { layout } from '../src/layout.js'
import { load } from '../src/document.js'
import { readPage } from '../src/streams.js'
import { fixture } from './fixtures.js'

// Synthetic text-show operations. A negative dx models shifted print margins.
function history({ dx = 0, ocr = false } = {}) {
  const pages = [[{ text: 'Highway Bridge Program', x: 250, y: 90, page: 0 }], []]
  const add = (text, x, y, width = 20, page = 1) => {
    const run = { text, x: x + dx, y, width, page, invisible: ocr }
    pages[page].push(run)
    return run
  }
  const columns = (y, page = 1) => {
    for (const [i, label] of ['Prior', '32/33', 'Beyond', 'Total'].entries())
      add(label, 203 + 64 * i, y, 20, page)
  }
  add('Responsible Agency', 27, 88)
  columns(88)
  add('Example City', 42, 110)
  const description = add('Replace the footbridge.', 217, 110)
  add('Phase Summary:', 63, 140)
  columns(140)
  add('PE', 142, 154)
  add('Total', 142, 168)
  add('Phase Funding Details:', 31, 200)
  add('Proj ID', 30, 214)
  add('Funds Src', 70, 214)
  add('Phase', 131, 214)
  columns(214)
  const record = (id, y, page = 1) => {
    add(id, 30, y, 20, page)
    add('Grant', 65, y, 20, page)
    add('PE', 127, y, 20, page)
    add('Fed. Reimb. Rate: 80%', 25, y + 14, 90, page)
    add('Change to prior-year allocation.', 145, y + 14, 120, page)
    add('Total:', 642, y + 14, 20, page)
  }
  record('1111', 228)
  return { pages, add, columns, record, description }
}

test('shifted Line Item layout keeps project text separate and associates each history row with its ID', () => {
  const { pages, add, record, description } = history({ dx: -12 })
  const first = add('350', 210, 228)
  record('2222', 270)
  const second = add('-350', 210, 270)
  const warnings = []
  const plan = layout(pages, 'line', {}, warnings)
  assert.ok(plan.some(n => n.role === 'P' && n.kids.includes(description)))
  const table = plan.filter(n => n.role === 'Table').at(-1)
  const [head, a, , b] = table.kids
  assert.deepEqual(a.kids[3].kids, [first])
  assert.deepEqual(b.kids[3].kids, [second])
  for (const row of [a, b]) {
    const cell = row.kids[3]
    assert.ok(cell.headers.includes(head.kids[3].id))
    assert.ok(cell.headers.includes(row.kids[0].id))
  }
  assert.ok(!b.kids[3].headers.includes(a.kids[0].id))
  assert.ok(warnings.some(s => s.includes('multiple project IDs')))
})

test('split negative OCR amount stays in one TD with all source operations and an empty adjacent cell', () => {
  const { pages, add } = history({ ocr: true })
  const pieces = [add('-1', 197, 228, 7), add('23, ', 204, 228, 12), add('456', 216, 228, 15)]
  const table = layout(pages, 'line').filter(n => n.role === 'Table').at(-1)
  assert.deepEqual(table.kids[1].kids[3].kids, pieces)
  assert.deepEqual(table.kids[1].kids[4].kids, [])
  pieces[1].text = '23'
  assert.throws(() => layout(pages, 'line'), /ambiguous amount/)
  pieces[1].text = '23, '
  pieces[1].invisible = false
  assert.throws(() => layout(pages, 'line'), /align|ambiguous/)
})

test('header borders require invisible OCR and a known location, with unchanged continuation years', () => {
  const { pages, add, columns, record } = history({ ocr: true })
  const border = add('I', 198, 88, 5)
  pages.push([])
  add('Responsible Agency', 27, 88, 90, 2)
  add('I', 198, 88, 5, 2)
  columns(88, 2)
  add('_', 209, 88, 0, 2)
  add('I', 738, 88, 5, 2)
  record('1111', 108, 2)
  const plan = layout(pages, 'line')
  assert.ok(plan.some(n => n.role === 'Artifact' && n.subtype === 'Layout' && n.kids.includes(border)))
  const keep = layout(pages, 'line', { decorative: false })
  assert.ok(keep.some(n => n.role === 'P' && n.kids.includes(border)))
  border.invisible = false
  const visible = layout(pages.slice(0, 2), 'line')
  assert.ok(visible.some(n => n.role === 'P' && n.kids.includes(border)))
  border.invisible = true
  pages[2].find(t => t.text === '32/33').text = '33/34'
  assert.throws(() => layout(pages, 'line'), /fiscal years changed/)
})

test('isolated missing footer glyph stays accessible and carries an encoding warning', () => {
  const { pages, add } = history()
  const glyph = add('\ufffd', 215, 588, 7)
  add('Page 2', 715, 595)
  const warnings = []
  const plan = layout(pages, 'line', {}, warnings)
  assert.ok(plan.some(n => n.role === 'P' && n.kids.includes(glyph)))
  assert.ok(warnings.some(s => s.includes('character encoding')))
  glyph.text = '123,456'
  assert.throws(() => layout(pages, 'line'), /uncertain continuation/)
})

async function itemRuns() {
  const doc = await load(await fixture('item'))
  return doc.getPages().map((p, i) => readPage(p, i).runs)
}

function checkCoverage(plan, pages) {
  const seen = new Set()
  function visit(n) {
    if (n.role) return n.kids.forEach(visit)
    assert.ok(!seen.has(n), 'source run used twice')
    seen.add(n)
  }
  plan.forEach(visit)
  assert.equal(seen.size, pages.flat().length)
  for (const run of pages.flat()) assert.ok(seen.has(run), 'missing source run')
}

test('Lump Sum Item preserves agency, count, construction title and signed amounts in fiscal order', async () => {
  const pages = await itemRuns()
  const plan = layout(pages, 'item')
  checkCoverage(plan, pages)
  assert.equal(plan.filter(n => n.role === 'H1').length, 1)
  assert.ok(plan.some(n => n.role === 'Artifact' && n.subtype === 'Header'))
  const index = plan.findIndex(n => n.role === 'Table')
  const [agency, count, table] = plan.slice(index - 2, index + 1)
  assert.equal(agency.role, 'H2')
  assert.deepEqual(agency.kids.map(t => t.text), ['9999', 'Example Metropolitan Planning Organization'])
  assert.equal(count.role, 'P')
  assert.deepEqual(count.kids.map(t => t.text), ['Number of Projects:', '3'])
  assert.match(table.summary, /construction.*funding source and fiscal year.*Example Metropolitan/)
  assert.equal(table.kids.length, 6)
  const [header, federal, , , advance, total] = table.kids.map(row => row.kids)
  assert.equal(header[0].kids[0].role, 'H3')
  assert.match(header[0].kids[0].kids[0].text, /under construction/)
  assert.equal(header[2].kids[0].text, '30/31')
  assert.ok(header.every(c => c.role === 'TH' && c.scope === 'Column'))
  assert.ok(table.kids.slice(1).every(row => row.kids.length === header.length &&
    row.kids[0].scope === 'Row' && row.kids.slice(1).every(c => c.role === 'TD')))
  assert.deepEqual(federal[2].kids, [])
  assert.equal(advance[2].kids[0].text, '-100')
  assert.equal(advance.at(-1).kids[0].text, '0')
  assert.equal(total.at(-1).kids[0].text, '3,805')
  const disabled = layout(pages, 'item', { summaries: false, running: false, numbers: false })
  assert.equal(disabled.find(n => n.role === 'Table').summary, undefined)
  assert.ok(!disabled.some(n => n.role === 'Artifact'))
})

test('shifted Item OCR keeps joined and split note labels, warns on unclear counts and retains all runs', async () => {
  const pages = await itemRuns()
  const [cover, body] = pages
  const notes = cover.find(t => t.text === 'Notes:')
  notes.text = 'Notes: 1)'
  cover.splice(cover.findIndex(t => t.text === '1)'), 1)
  for (const [text, x] of [['2', 120], [') ', 126], ['One more note.', 150]])
    cover.push({ ...notes, text, x, y: 220 })
  for (const run of pages.flat()) {
    run.x -= 12
    run.invisible = true
  }
  body.find(t => t.text === '9999').text = 'xxxx'
  body.find(t => t.text === '3').text = 'a'
  const warnings = []
  const plan = layout(pages, 'item', {}, warnings)
  checkCoverage(plan, pages)
  const items = plan.find(n => n.role === 'L').kids
  assert.equal(items.length, 2)
  assert.deepEqual(items[0].kids[0].kids, [notes])
  assert.deepEqual(items[1].kids[0].kids.map(t => t.text), ['2', ') '])
  assert.ok(warnings.some(s => s.includes('project count')))
  assert.ok(warnings.some(s => s.includes('placeholder')))
  assert.ok(warnings.some(s => s.includes('first cover note')))
})

test('Item layout stops on unfamiliar grids, misplaced amounts and unrecognized cover sections', async () => {
  const pages = await itemRuns()
  const [, body] = pages
  const label = body.find(t => t.text === 'Local Match')
  label.text = 'Unidentified source'
  assert.throws(() => layout(pages, 'item'), /unrecognized Lump Sum Item funding rows/)
  label.text = 'Local Match'
  const amount = body.find(t => t.text === '-100')
  amount.x += 30
  assert.throws(() => layout(pages, 'item'), /ambiguous amount|align/)
  const title = body.find(t => t.text.includes('under construction'))
  pages[0].push({ ...title, page: 0, y: 340 })
  assert.throws(() => layout(pages, 'item'), /separate report cover/)
})
