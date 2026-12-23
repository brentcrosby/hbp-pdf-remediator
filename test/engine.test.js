import { createHash } from 'node:crypto'
import test from 'node:test'
import assert from 'node:assert/strict'
import { PDFDocument, PDFString } from 'pdf-lib'
import { fixture } from './fixtures.js'
import { processPDF, inspect } from '../src/core.js'
import { load, inspectTree, key, annotations, name, save } from '../src/document.js'
import { N, raw, get, list, readPage, decode, operators } from '../src/streams.js'
import { layout } from '../src/layout.js'

const getRuns = (d) => d.getPages().map((p, i) => readPage(p, i).runs)
const readText = (d) =>
  getRuns(d)
    .flat()
    .map((t) => [t.text, t.x, t.y])
const full = (b) => processPDF(b, { mode: 'full' })
const attr = (d, k) => name(get(get(d, 'A'), k))
for (const format of ['lump', 'line']) {
  test(
    format + ' full, repeated repair and strip preserve text, geometry, links and sparse grids',
    async () => {
      const b = await fixture(format),
        before = b.slice(),
        source = await load(b)
      assert.deepEqual(await inspect(b), { format, pages: 2, tags: 0, tagged: false })
      await assert.rejects(processPDF(b), /No existing/)
      const out = await full(b)
      assert.deepEqual(b, before)
      const doc = await load(out.bytes),
        tree = inspectTree(doc)
      assert.equal(tree.nodes.filter((n) => n.role === 'H1').length, 1)
      assert.equal(tree.nodes.filter((n) => n.role === 'LI').length, 1)
      assert.equal(tree.nodes.filter((n) => n.role === 'H3').length, 1)
      assert.equal(tree.nodes.filter((n) => n.role === 'TH').length, 14)
      const table = tree.nodes.find((n) => n.role === 'Table')
      assert.match(attr(table.d, 'Summary'), /phase and fiscal year/)
      assert.equal(table.kids.length, 5)
      for (const [i, tr] of table.kids.entries()) {
        assert.equal(tr.role, 'TR')
        assert.equal(tr.kids.length, 10)
        for (const [j, cell] of tr.kids.entries()) {
          assert.equal(cell.role, i && j ? 'TD' : 'TH')
          if (!i || !j) assert.equal(attr(cell.d, 'Scope'), i ? 'Row' : 'Column')
        }
      }
      const amounts = getRuns(doc)[1].filter((t) => t.text === '-125' || t.text === '0')
      assert.equal(amounts.length, 3)
      for (const t of amounts) {
        const td = tree.byMC.get(key(1, t.old))
        assert.equal(td.role, 'TD')
        assert.equal(td.parent.kids.indexOf(td), 2)
      }
      assert.equal(out.report.emptyCells, 22)
      assert.equal(out.report.links, 1)
      const link = annotations(doc.getPage(0))[0]
      const owner = tree.ann.get(String(link.ref))
      assert.equal(owner.role, 'Link')
      assert.equal(owner.ids.length, 1)
      assert.equal(name(get(get(link.dict, 'A'), 'URI')), 'https://example.org/bridge-guide')
      assert.deepEqual(readText(doc), readText(source))
      assert.equal(name(get(doc.catalog, 'Lang')), 'en-US')
      assert.equal(name(get(doc.getPage(0).node, 'Tabs')), 'S')
      await assert.rejects(full(out.bytes), /already tagged/)
      const repaired = await processPDF(out.bytes, { mode: 'repair' })
      assert.equal(repaired.report.reusedTags, tree.nodes.length)
      assert.equal(repaired.report.emptyCells, 0)
      assert.equal(repaired.report.summaries, 0)
      assert.equal(repaired.report.scopes, 0)
      assert.equal(repaired.report.retainedMCIDs, tree.byMC.size)
      const preserved = await processPDF(out.bytes, { mode: 'repair', tables: false })
      assert.ok(preserved.report.limited)
      assert.equal(preserved.report.outputTags, tree.nodes.length)
      assert.equal(preserved.report.tables, 0)
      const baseline = await processPDF(out.bytes, { mode: 'strip' })
      const stripped = await load(baseline.bytes)
      assert.deepEqual(await inspect(baseline.bytes), { format, pages: 2, tags: 0, tagged: false })
      assert.deepEqual(readText(stripped), readText(source))
      for (const p of stripped.getPages()) {
        assert.equal(raw(p.node, 'StructParents'), undefined)
        assert.equal(readPage(p, 0, true).markedCount, 0)
        for (const { dict } of annotations(p)) assert.equal(raw(dict, 'StructParent'), undefined)
      }
      assert.equal(annotations(stripped.getPage(0)).length, 1)
    }
  )
}

test('a damaged synthetic table is repaired while unrelated element references survive', async () => {
  const out = await full(await fixture())
  const doc = await load(out.bytes),
    { nodes } = inspectTree(doc)
  const header = nodes.find((n) => n.role === 'TH'),
    h1 = nodes.find((n) => n.role === 'H1'),
    table = nodes.find((n) => n.role === 'Table')
  header.d.set(N('S'), N('TD'))
  header.d.delete(N('A'))
  nodes.find((n) => n.role === 'H2').d.set(N('S'), N('H1'))
  table.d.set(N('A'), doc.context.obj({ O: 'Table', Summary: PDFString.of(doc.getTitle()) }))
  const row = table.kids[1]
  const cells = get(row.d, 'K')
  cells.remove(row.kids.findIndex((n) => n.role === 'TD' && !n.ids.length))
  const p = doc.getPage(0)
  p.node.set(N('StructParents'), doc.context.obj(1234))
  annotations(p)[0].dict.delete(N('StructParent'))
  const result = await processPDF(await save(doc), { mode: 'repair' })
  const repaired = inspectTree(await load(result.bytes))
  assert.equal(repaired.nodes.find((n) => n.role === 'H1').ref, h1.ref)
  assert.equal(repaired.nodes.find((n) => n.role === 'TH').ref, header.ref)
  assert.equal(repaired.nodes.find((n) => n.role === 'Table').kids[1].kids.length, 10)
  assert.ok(result.report.inputTreeIssues.incorrectParentTree > 0)
  assert.equal(result.report.summaries, 1)
  assert.equal(result.report.scopes, 1)
  assert.equal(result.report.emptyCells, 1)
  assert.equal(result.report.h1, 1)
  assert.equal(repaired.problems.incorrectParentTree, 0)
})

test('strip removes old XMP identification and preserves encoded semantics and literal delimiter text', async () => {
  const d = await PDFDocument.create()
  const p = d.addPage(),
    ctx = d.context
  d.catalog.set(
    N('Metadata'),
    ctx.register(
      ctx.stream(
        '<rdf:Description xmlns:ua="http://www.aiim.org/pdfua/ns/id/" ua:part="1"><ua:rev>2024</ua:rev></rdf:Description>',
        { Type: 'Metadata', Subtype: 'XML' }
      )
    )
  )
  const src = '/P << /ActualText (a\\(b\\) EMC) /MCID 7 >> BDC\nBT (A BDC EMC \\050123\\051) Tj ET\nEMC\n'
  p.node.set(N('Contents'), ctx.register(ctx.flateStream(src)))
  const result = await processPDF(await d.save(), { mode: 'strip' })
  const out = await load(result.bytes)
  assert.doesNotMatch(decode(get(out.catalog, 'Metadata')), /ua:(part|rev)/)
  const text = decode(get(out.getPage(0).node, 'Contents'))
  assert.match(text, /\/ActualText/)
  assert.doesNotMatch(text, /\/MCID/)
  assert.match(text, /A BDC EMC/)
  assert.equal([...operators(text)].filter((o) => o.op === 'Tj').length, 1)
})

test('unknown inputs, unsupported modes, layers and malformed streams stop safely', async () => {
  const d = await PDFDocument.create()
  d.addPage([792, 612])
  await assert.rejects(full(await d.save()), /Unrecognized/)
  d.catalog.set(N('OCProperties'), d.context.obj({}))
  await assert.rejects(full(await d.save()), /Layers/)
  const b = await fixture()
  await assert.rejects(processPDF(b, { mode: 'full', template: 'line' }), /conflicts/)
  await assert.rejects(processPDF(b, { mode: 'full', tables: false }), /requires table/)
  await assert.rejects(processPDF(b, { mode: 'unrelated' }), /Unknown/)
  await assert.rejects(full(new Uint8Array([0, 1, 2])))
  assert.throws(() => [...operators('/P (unclosed')], /Unclosed/)
  assert.throws(() => [...operators('BI /W 10 ID')], /Inline/)
})

test('ambiguous monetary cell or missing fiscal column blocks layout', async () => {
  const pages = getRuns(await load(await fixture()))
  const row = pages[1],
    amount = row.find((t) => t.text === '-125')
  row.push({ ...amount })
  assert.throws(() => layout(pages, 'lump'), /ambiguous amount/)
  row.pop()
  row.splice(
    row.findIndex((t) => t.text === '31/32'),
    1
  )
  assert.throws(() => layout(pages, 'lump'), /fiscal-year/)
})

test('individual switches affect the produced structure and warnings', async () => {
  const b = await fixture()
  const { bytes, report } = await processPDF(b, {
    mode: 'full',
    summaries: false,
    running: false,
    numbers: false,
    headings: false,
    links: false,
    decorative: false,
    metadata: false,
    order: false
  })
  const d = await load(bytes),
    tree = inspectTree(d)
  assert.equal(report.h1, 1)
  assert.equal(report.artifacts, 0)
  assert.equal(report.links, 0)
  assert.equal(report.summaries, 0)
  assert.equal(tree.nodes.filter((n) => n.role === 'H2').length, 0)
  assert.ok(report.warnings.length)
  assert.equal(get(d.catalog, 'Lang'), undefined)
  assert.equal(tree.ann.size, 0)
  assert.equal(annotations(d.getPage(0)).length, 1)
})
test('repair prunes stale grid estimates only and preserves shared styling', async () => {
  const doc = await load((await full(await fixture())).bytes)
  const {nodes} = inspectTree(doc), ctx = doc.context
  const row = nodes.find((n) => n.role === 'Table').kids[1]
  const cell = row.kids[1], title = nodes.find(n => n.role === 'H1')
  const shared = ctx.register(ctx.obj({ O: 'Layout', ADBE_MinWidth: 85, LineHeight: 12, BorderColor: [0, 0, 0] }))
  title.d.set(N('A'), shared)
  cell.d.set(N('A'), ctx.obj([shared, { O: 'ADBE_Table', ADBE_Confidence: 62 }]))
  const check = async (bytes, expected) => {
    const out = await processPDF(bytes)
    const updated = inspectTree(await load(out.bytes)).nodes
    const a = ref => list(get(updated.find(n => n.ref === ref).d, 'A'))[0]
    assert.equal(out.report.staleAttributesRemoved, expected)
    assert.equal(get(a(title.ref), 'ADBE_MinWidth').asNumber(), 85)
    assert.equal(!!raw(a(cell.ref), 'ADBE_MinWidth'), expected === 0)
    assert.equal(get(a(cell.ref), 'LineHeight').asNumber(), 12)
    assert.equal(get(a(cell.ref), 'BorderColor').size(), 3)
  }
  await check(await save(doc), 0)
  get(row.d, 'K').remove(row.kids.findIndex(n => n.role === 'TD' && !n.ids.length))
  await check(await save(doc), 2)
})

test('preflight compares serialized copies and distinguishes a deliberately stripped copy', async () => {
  const input = await fixture('lump')
  const { bytes, report } = await full(input)
  assert.equal(report.preflightBefore.tags, 0)
  assert.equal(report.preflight.h1, 1)
  assert.equal(report.preflight.pac3Executed, false)
  assert.equal(report.sha256, createHash('sha256').update(bytes).digest('hex'))
  assert.ok(report.preflightChanges.some(c => c.id === 'tree' &&
    c.before.status === 'issue' && c.after.status === 'clear'))
  const stripped = (await processPDF(bytes, { mode: 'strip' })).report
  assert.equal(stripped.preflightBefore.tags, report.preflight.tags)
  assert.equal(stripped.preflight.tags, 0)
  assert.ok(stripped.preflightChanges.some(c => c.id === 'tree' &&
    c.before.status === 'clear' && c.after.status === 'issue'))
  assert.equal(stripped.pac3Executed, false)
  assert.equal(stripped.pac3Review, undefined)
})
