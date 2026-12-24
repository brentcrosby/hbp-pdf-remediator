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
      const { diagnostics, ...info } = await inspect(b)
      assert.deepEqual(info, { format, pages: 2, tags: 0, tagged: false })
      assert.ok(diagnostics.length > 0)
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
      assert.deepEqual(await inspect(baseline.bytes), { ...info, diagnostics })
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

test('unknown inputs, unsupported modes, portfolios and malformed streams stop safely', async () => {
  const d = await PDFDocument.create()
  d.addPage([792, 612])
  await assert.rejects(full(await d.save()), /Unrecognized/)
  d.catalog.set(N('Collection'), d.context.obj({ View: 'D' }))
  await assert.rejects(full(await d.save()), /portfolio/)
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

import { inspectPacket, verifyIdentification, uaDecision, finishUa } from '../src/ua.js'

const ns = 'http://www.aiim.org/pdfua/ns/id/'
const rdf = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#'
const field = '<pdfuaid:part>1</pdfuaid:part>'
const packet = body => '<rdf:RDF xmlns:rdf="' + rdf + '"><rdf:Description rdf:about="" xmlns:pdfuaid="' +
  ns + '">' + body + '</rdf:Description></rdf:RDF>'

test('only one newly written PDF/UA-1 part in the document RDF is accepted', () => {
  assert.ok(inspectPacket(packet(field)).identified)
  assert.ok(inspectPacket(packet('<!--' + field + '-->')).empty)
  for (const xml of [packet(field + field), packet(field.replace('1','2')),
    packet(field + '<pdfuaid:rev>2024</pdfuaid:rev>'),
    packet(field).replaceAll('pdfuaid', 'alias'), packet(field).replace(ns, 'urn:wrong'),
    packet('').replace('<rdf:Description', '<rdf:Description pdfuaid:part="1"')])
    assert.equal(inspectPacket(xml).identified, false)
  assert.throws(() => inspectPacket('<!DOCTYPE foo>' + packet(field)))
})

test('identification cannot survive stripping, limited repair or a disabled metadata switch', async () => {
  const d = await load((await full(await fixture())).bytes), ctx = d.context
  d.catalog.set(N('Metadata'), ctx.register(ctx.stream(packet(field), { Type:'Metadata', Subtype:'XML' })))
  const b = await save(d)
  verifyIdentification(await load(b), true)
  for (const [options, state] of [[{mode:'strip'}, 'stripped'], [{tables:false}, 'withheld'],
    [{metadata:false}, 'disabled'], [{}, 'withheld']]) {
    const {bytes, report} = await processPDF(b, options)
    assert.equal(report.pdfUa1.status, state)
    assert.equal(report.pdfUa1.identified, false)
    verifyIdentification(await load(bytes), false)
    if (!Object.keys(options).length) assert.ok(report.pdfUa1.blockingChecks.includes('embedding'))
  }
})

test('incomplete or unsafe checks never qualify an export for identification', async () => {
  const {report} = await full(await fixture())
  assert.equal(uaDecision({...report, preflight:null}).status, 'withheld')
  assert.equal(uaDecision({...report, preflightBefore:null}).status, 'withheld')
  for (const id of ['scope','mcid','link-owner','notdef-winansi']) {
    const copy = structuredClone(report)
    copy.preflight.checks.find(c => c.id === id).status = 'issue'
    assert.ok(uaDecision(copy).blockingChecks.includes(id))
  }
})

test('a failed read-back returns the untouched verified bytes and no claimed ID', async () => {
  // Isolate the transaction with a stub preflight. Nothing is saved to disk.
  const {bytes, report} = await full(await fixture())
  const q = report.preflight
  for (const c of q.checks) if (c.id === 'embedding' || c.id === 'notdef-winansi') c.status = 'clear'
  assert.equal(uaDecision(report), null)
  const original = bytes.slice()
  let checked = false
  const simulatedFailure = async candidate => {
    verifyIdentification(await load(candidate), true)
    checked = true
    throw Error('Test read-back failure')
  }
  const returned = await finishUa(bytes, report, simulatedFailure, null, () => {})
  assert.equal(checked, true)
  assert.deepEqual(returned, original)
  assert.equal(report.pdfUa1.identified, false)
  assert.match(report.pdfUa1.reason, /Test read-back failure/)
  assert.equal(report.preflight.checks.find(c => c.id === 'ua-id').status, 'issue')
})

// Synthetic horizontal CID dictionaries for the layout reader. These are
// parser tests only. They contain no font programs or report material.
async function cidSample(fault = '') {
  const doc = await PDFDocument.create(), ctx = doc.context, page = doc.addPage([792, 612])
  const reg = d => ctx.register(ctx.obj(d))
  const system = {
    Registry: PDFString.of('Test'),
    Ordering: PDFString.of('Identity'),
    Supplement: 0
  }
  const stream = (s, attrs = {}) => ctx.register(ctx.flateStream(s, attrs))
  const wmode = fault === 'vertical' ? 1 : 0
  const map = stream([
    'begincmap', '/CMapType 1 def', '/CMapName /DLIdent-H def', '/WMode ' + wmode + ' def',
    '1 begincodespacerange', '<0000> <FFFF>', 'endcodespacerange',
    '2 begincidrange', '<0000> <00FF> ' + (fault === 'shifted' ? 1 : 0),
    '<0100> <FFFF> 256', 'endcidrange', 'endcmap'
  ].join('\n'), {Type:'CMap', CMapName:'DLIdent-H', CIDSystemInfo:system, WMode:wmode})
  const toUnicode = stream([
    'begincmap', '/CMapType 2 def',
    '1 begincodespacerange', '<0000> <FFFF>', 'endcodespacerange',
    '2 beginbfchar', '<0010> <002D>', '<0020> <0020>', 'endbfchar',
    '1 beginbfrange', '<0100> <0109> <0030>', 'endbfrange', 'endcmap'
  ].join('\n'))
  const descendant = reg({
    Type:'Font', Subtype:'CIDFontType2', BaseFont:'TESTAA+Demo',
    CIDSystemInfo:system, CIDToGIDMap:'Identity',
    DW:250, W:[16,[300], 256,265,500]
  })
  const font = Encoding => reg({
    Type:'Font', Subtype:'Type0', BaseFont:'TESTAA+Demo', DescendantFonts:[descendant],
    Encoding, ...(fault === 'no-unicode' ? {} : {ToUnicode:toUnicode})
  })
  page.node.set(N('Resources'), ctx.obj({Font:{F0:font(map),F1:font('Identity-H')}}))
  const amount = fault === 'truncated' ? '0010010101' : fault === 'unmapped' ? '001001010240' : '0010010101020105'
  // Each code takes two bytes, including the space, so Tw cannot apply.
  const ops = 'BT /F0 10 Tf 9 Tw 40 512 Td <' + amount + '> Tj ' +
    '/F1 10 Tf [(\\000\\040) 50 <0100>] TJ ET'
  page.node.set(N('Contents'), stream(ops))
  return load(await doc.save())
}

test('DLIdent-H and Identity-H preserve signs, zeroes, byte boundaries, CID widths and TJ spacing', async () => {
  const d = await cidSample()
  const parsed = readPage(d.getPage(0), 0)
  assert.deepEqual(parsed.runs.map(t => t.text), ['-125', ' 0'])
  assert.deepEqual(parsed.runs.map(t => [t.x, t.y, t.width]), [[40, 100, 18], [58, 100, 7]])
  const rendered = new TextDecoder().decode(parsed.render((_, code) => code))
  assert.ok(rendered.includes('<0010010101020105> Tj'))
  assert.ok(rendered.includes('[(\\000\\040) 50 <0100>] TJ'))
})

for (const defect of ['vertical','shifted','no-unicode','unmapped','truncated']) {
  test('unsupported CID data stops layout without changing the page stream: ' + defect, async () => {
    const d = await cidSample(defect), page = d.getPage(0)
    assert.throws(() => readPage(page, 0))
    // Strip is deliberately independent of text decoding.
    const parsed = readPage(page, 0, true)
    assert.equal(new TextDecoder().decode(parsed.render()), decode(get(page.node, 'Contents')))
  })
}

test('Lump Sum Item is distinct from Backup in all three modes', async () => {
  const plain = await fixture('item')
  const info = await inspect(plain)
  assert.equal(info.format, 'item')
  assert.match(info.diagnostics[0], /Lump Sum Item/)
  await assert.rejects(processPDF(plain, { mode: 'full', template: 'lump' }), /conflicts/)
  const output = await processPDF(plain, { mode: 'full', template: 'item' })
  const repaired = await processPDF(output.bytes, { mode: 'repair' })
  for (const {bytes, report} of [output, repaired]) {
    assert.equal(report.format, 'item')
    assert.equal(report.h1, 1)
    assert.equal(report.tables, 1)
    assert.equal(report.links, 1)
    assert.equal(report.preflight.stats.fiscalPositions, 17)
    assert.equal(report.preflight.stats.emptyDataCells, 28)
    const d = await load(bytes)
    const tree = inspectTree(d), table = tree.nodes.find(t => t.role === 'Table')
    assert.match(attr(table.d,'Summary'), /construction.*fiscal year.*Example Metropolitan/i)
    assert.equal(table.kids.length, 6)
    for (const [r, tr] of table.kids.entries()) {
      assert.equal(tr.kids.length, 10)
      for (const [c, cell] of tr.kids.entries()) {
        assert.equal(cell.role, r && c ? 'TD' : 'TH')
        if (cell.role === 'TH') assert.equal(attr(cell.d, 'Scope'), r ? 'Row' : 'Column')
      }
    }
    const minus = readPage(d.getPage(1),1).runs.find(t => t.text.trim() === '-100')
    assert.equal(tree.byMC.get(key(1,minus.old)), table.kids[4].kids[2])
    assert.deepEqual(readText(d), readText(await load(plain)))
  }
  const blank = await processPDF(repaired.bytes, {mode:'strip'})
  assert.deepEqual(await inspect(blank.bytes), info)
})

test('only reconcile the verified FileMaker registry pair when no other encoding shares it', async () => {
  const { normalizeCID, cidPairs } = await import('../src/features.js')
  const doc = await cidSample(), ctx = doc.context
  const [first,other] = cidPairs(doc)
  const info = reg => ctx.obj({Registry:PDFString.of(reg),Ordering:PDFString.of('Identity'),Supplement:0})
  first.child.set(N('CIDSystemInfo'), info('Adobe'))
  const src = '/Registry (Datalogics) def /Ordering (Identity) def /Supplement 0 def\n' + decode(first.enc)
  const encoding = ctx.flateStream(src,{CMapName:'DLIdent-H',CIDSystemInfo:info('Datalogics')})
  const fonts = ctx.enumerateIndirectObjects().map(([,o])=>o).filter(o=>String(get(o,'Subtype'))==='/Type0')
  assert.equal(fonts.length,2)
  assert.equal(first.child, other.child)
  const ref = ctx.register(encoding)
  fonts[0].set(N('Encoding'), ref)
  assert.equal(normalizeCID(doc),0)
  assert.equal(cidPairs(doc)[0].compatible,false)
  fonts[1].set(N('Encoding'), ref)
  assert.equal(normalizeCID(doc),1)
  assert.ok(cidPairs(doc).every(p => p.compatible))
  assert.equal(normalizeCID(doc),0)
  assert.equal(decode(encoding),src)
})

test('a deletion is limited to the confirmed occurrence and keeps the next text position', async () => {
  const {glyphReview} = await import('../src/glyphs.js')
  const doc = await cidSample(), page = doc.getPage(0)
  const set = s => page.node.set(N('Contents'),doc.context.register(doc.context.flateStream(s)))
  set('BT /F0 10 Tf 40 512 Td [<010000000101> 20 <0000>] TJ <0102> Tj ET')
  const preview = glyphReview([])
  const before = readPage(page,0,false,preview)
  assert.equal(preview.pending.length,2)
  assert.equal(before.runs[0].text,'0\ufffd1\ufffd')
  const auto = glyphReview([], true)
  const batch = readPage(page,0,false,auto)
  assert.equal(batch.runs[0].text,'01')
  assert.equal(batch.runs[1].x,before.runs[1].x)
  assert.equal(auto.removed.length,2)
  assert.deepEqual(auto.candidates.map(c=>c.deleted), [true,true])
  assert.equal(auto.decide({...preview.pending[0], editable:false}), false)
  assert.equal(auto.decide({...preview.pending[0], x:-1}), false)
  const review = glyphReview([preview.pending[0].id])
  const revised = readPage(page,0,false,review)
  assert.equal(review.removed.length,1)
  assert.equal(review.pending[0].id,preview.pending[1].id)
  set(new TextDecoder().decode(revised.render((_,op) => op)))
  const after = readPage(page,0)
  assert.equal(after.runs[0].text,'01\ufffd')
  assert.equal(after.runs[1].x,before.runs[1].x)
  await assert.rejects(processPDF(await fixture('line'),{mode:'full',removeGlyphs:['stale']}),/could not be matched/)
})

test('an inconclusive glyph probe alone does not block identification, a confirmed fault does', async () => {
  const {report} = await full(await fixture())
  const check = id => report.preflight.checks.find(c => c.id === id)
  check('embedding').status = 'clear'
  check('notdef-winansi').status = 'untested'
  assert.equal(uaDecision(report), null)
  check('notdef-winansi').status = 'issue'
  assert.ok(uaDecision(report).blockingChecks.includes('notdef-winansi'))
})

test('custom title replaces Info and XMP, including attributes, and actual table summaries', async () => {
  const title = 'North & South – <HBP> "Été" 東'
  const input = await load(await fixture('item')), ctx = input.context
  input.setTitle('Old title')
  input.setSubject('old subject')
  input.setKeywords(['original'])
  const xmp = '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
    '<rdf:Description rdf:about="" xmlns:d="http://purl.org/dc/elements/1.1/" ' +
    'xmlns:p="http://ns.adobe.com/pdf/1.3/" p:Keywords="old keywords" d:description="old text">' +
    '<d:title>old value</d:title><d:subject/><p:Producer>Original producer</p:Producer>' +
    '</rdf:Description></rdf:RDF>'
  input.catalog.set(N('Metadata'),ctx.register(ctx.stream(xmp,{Type:'Metadata',Subtype:'XML'})))
  const source = await save(input)
  const first = await processPDF(source,{mode:'full',customTitle:title})
  for (const [out,want] of [[first,title],
    [await processPDF(first.bytes,{customTitle:'Repaired'}),'Repaired'],
    [await processPDF(first.bytes,{tables:false,customTitle:'Limited'}),'Limited']]) {
    const doc = await load(out.bytes)
    assert.deepEqual([doc.getTitle(),doc.getSubject(),doc.getKeywords()],[want,want,want])
    const xml = decode(get(doc.catalog,'Metadata'))
    assert.match(xml,/Original producer/)
    assert.doesNotMatch(xml,/old keywords|old text|old value/)
    assert.equal(out.report.summaries,1)
    const table = inspectTree(doc).nodes.find(t=>t.role==='Table')
    assert.ok(list(get(table.d,'A')).some(a => name(get(doc.context.lookup(a),'Summary')) === want))
    assert.deepEqual(readText(doc),readText(input))
    assert.equal(out.report.h1,1)
  }
  const auto = await processPDF(source,{mode:'full',customTitle:title,summaryStyle:'automatic'})
  assert.match(attr(inspectTree(await load(auto.bytes)).nodes.find(t=>t.role==='Table').d,'Summary'),/construction/)
  const off = await processPDF(source,{mode:'full',metadata:false,customTitle:title})
  assert.equal((await load(off.bytes)).getTitle(),'Old title')
  const stripped = await processPDF(first.bytes,{mode:'strip',customTitle:'Ignored'})
  assert.equal((await load(stripped.bytes)).getTitle(),title)
})

test('printed arithmetic is advisory while glyph and fiscal errors still block identification', async () => {
  const input = await fixture('line', {totalOffset: -250})
  const {report, bytes} = await full(input)
  assert.deepEqual(readText(await load(bytes)), readText(await load(input)))
  const checks = report.preflight.checks
  const totals = checks.find(c => c.id === 'totals')
  assert.equal(totals.status, 'review')
  assert.ok(totals.examples.some(x => x.endsWith('difference -250')))
  // Synthetic Helvetica is unembedded. Isolate the policy on a copy of
  // the scan only. No identifier is written to the fixture.
  assert.equal(report.pdfUa1.identified, false)
  assert.ok(!report.pdfUa1.blockingChecks.includes('totals'))
  for (const c of checks) if (['embedding','notdef-winansi'].includes(c.id)) c.status = 'clear'
  assert.equal(uaDecision(report), null)
  report.options.totalsPolicy = 'block'
  assert.deepEqual(uaDecision(report).blockingChecks, ['totals'])
  report.options.totalsPolicy = 'review'
  totals.count = 150
  assert.equal(uaDecision(report), null)
  for (const [id, status] of [['notdef-winansi','issue'], ['fiscal-alignment','review'], ['totals','issue']]) {
    const copy = structuredClone(report)
    copy.preflight.checks.find(c => c.id === id).status = status
    assert.ok(uaDecision(copy).blockingChecks.includes(id))
  }
  report.preflight.stats.unmatchedAmountRuns = 1
  assert.equal(uaDecision(report).status, 'withheld')
})
