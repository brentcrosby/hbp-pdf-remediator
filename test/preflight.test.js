// In-memory synthetic documents. No public report files are required.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PDFDocument, PDFName, PDFString } from 'pdf-lib'
import { scan } from '../src/check.js'
const N = PDFName.of,
  S = PDFString.of
async function synthetic(defect = '') {
  const doc = await PDFDocument.create(),
    c = doc.context,
    p = doc.addPage([792, 612]),
    cat = doc.catalog
  const obj = (x) => c.obj(x),
    reg = (x) => c.register(obj(x))
  const root = reg({ Type: 'StructTreeRoot' }),
    main = reg({ Type: 'StructElem', P: root, S: 'Document' })
  const put = (ref, k, v) => c.lookup(ref).set(N(k), obj(v))
  cat.set(N('StructTreeRoot'), root)
  cat.set(N('MarkInfo'), obj({ Marked: true, Suspects: defect === 'suspects' }))
  cat.set(N('Lang'), S('en-US'))
  cat.set(N('ViewerPreferences'), obj({ DisplayDocTitle: true }))
  const part = defect === 'no-id' ? '' : ' mine:part="1"'
  // The identification is a parser fixture only. This sample is never exported.
  const xml =
    '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:mine="http://www.aiim.org/pdfua/ns/id/" xmlns:d="http://purl.org/dc/elements/1.1/" d:title="Fixture"' +
    part +
    '/></rdf:RDF>'
  cat.set(N('Metadata'), c.register(c.stream(xml, { Type: 'Metadata', Subtype: 'XML' })))
  put(root, 'K', main)
  const elem = (P, role, attr = {}) => reg({ Type: 'StructElem', Pg: p.ref, P, S: role, ...attr })
  const title = elem(main, 'H1', { K: 0 }),
    second = elem(main, defect === 'skip' ? 'H3' : 'H2', { K: 1 })
  const t = elem(main, 'Table', { A: { O: 'Table', Summary: S('Amounts by phase') } }),
    r = elem(t, 'TR'),
    d = elem(t, 'TR')
  const a = elem(r, 'TH', { K: 2, A: { O: 'Table', Scope: 'Column' } })
  const b = elem(r, 'TH', {
    K: 3,
    A: defect === 'noscope' ? { O: 'Table' } : { O: 'Table', Scope: 'Column' },
  })
  const h = elem(d, 'TH', { K: 4, A: { O: 'Table', Scope: 'Row' } })
  const td = elem(d, 'TD', { K: 5 })
  if (defect === 'norow') put(h, 'A', { O: 'Table', Scope: 'Column' })
  if (defect === 'span') put(td, 'A', { O: 'Table', RowSpan: 3 })
  if (defect === 'bad-id') put(td, 'A', { O: 'Table', Headers: [S('outside-table')] })
  if (defect === 'loop' || defect === 'explicit') {
    put(h, 'ID', S('h'))
    put(b, 'ID', S('b'))
    put(root, 'IDTree', { Names: [S('b'), b, S('h'), h] })
    put(td, 'A', { O: 'Table', Headers: [S('b'), S('h')] })
    put(h, 'A', defect === 'loop' ? { O: 'Table', Headers: [S('b')] } : { O: 'Table' })
    put(b, 'A', defect === 'loop' ? { O: 'Table', Headers: [S('h')] } : { O: 'Table' })
  }
  if (defect === 'bad-row') put(td, 'S', 'Span')
  if (defect === 'summary') c.lookup(t).delete(N('A'))
  put(r, 'K', [a, b])
  put(d, 'K', defect === 'uneven' ? [h] : [h, td])
  put(t, 'K', [r, d])
  const annotation = reg({
    Type: 'Annot',
    Subtype: 'Link',
    P: p.ref,
    StructParent: 1,
    Rect: [30, 295, 188, 312],
    Contents: S('Guide'),
    A: { S: 'URI', URI: S('https://example.org') },
  })
  if (defect === 'contents') c.lookup(annotation).delete(N('Contents'))
  const l = elem(main, defect === 'link' ? 'P' : 'Link', {
    Alt: S('Guide'),
    K: [6, { Type: 'OBJR', Obj: annotation, Pg: p.ref }],
  })
  put(main, 'K', [title, second, t, l])
  put(root, 'ParentTree', { Nums: [0, [title, second, a, b, h, td, l], 1, defect === 'parent' ? td : l] })
  if (defect === 'role') put(root, 'RoleMap', { Fancy: 'Rare', Rare: 'Fancy' })
  if (defect === 'remap') put(root, 'RoleMap', { P: 'H2' })
  put(p.ref, 'StructParents', 0)
  put(p.ref, 'Tabs', defect === 'tabs' ? 'R' : 'S')
  put(p.ref, 'Annots', [annotation])
  put(p.ref, 'Resources', {
    Font: { F: reg({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', Encoding: 'WinAnsiEncoding' }) },
  })
  const operators = [
    'Highway Bridge Program',
    'Lump Sum Backup',
    'Phase',
    'Prior',
    'PE',
    '1,250',
    'https://example.org',
  ].map(
    (s, i) =>
      '/Span << /MCID ' + i + ' >> BDC BT /F 10 Tf 30 ' + (600 - i * 50) + ' Td (' + s + ') Tj ET EMC',
  )
  if (defect === 'artifact') operators[5] = '/Artifact BMC ' + operators[5] + ' EMC'
  if (defect === 'unowned') operators.push('BT /F 12 Tf 10 50 Td (Lost) Tj ET')
  if (defect === 'dup') operators.push(operators[0])
  put(p.ref, 'Contents', c.register(c.flateStream(operators.join('\n'))))
  return doc.save()
}
const by = (r, id) => r.checks.find((x) => x.id === id)
test('control, alternate namespace prefix, immutable input, 11 groups', async () => {
  const x = await synthetic(),
    before = x.slice()
  const r = await scan(x)
  assert.deepEqual(x, before)
  assert.equal(new Set(r.checks.map((x) => x.group)).size, 11)
  assert.equal(r.pac3Executed, false)
  assert.equal(r.h1, 1)
  assert.equal(r.tables, 1)
  for (const id of [
    'title',
    'ua-id',
    'tabs',
    'link-owner',
    'link-index',
    'coverage',
    'scope',
    'grid',
    'no-target',
    'amounts',
    'summary',
  ])
    assert.equal(by(r, id).status, 'clear', id)
  assert.equal(by(r, 'via-header').count, 1)
  assert.equal(by(r, 'embedding').status, 'issue')
})
test('explicit references substitute for missing Scope', async () => {
  const r = await scan(await synthetic('explicit'))
  assert.equal(by(r, 'scope').status, 'clear')
  assert.equal(by(r, 'headers').status, 'clear')
})
for (const [defect, id] of Object.entries({
  'no-id': 'ua-id',
  skip: 'heading-level',
  noscope: 'scope',
  norow: 'no-target',
  span: 'spans',
  'bad-row': 'table-nesting',
  'bad-id': 'headers',
  loop: 'header-cycle',
  summary: 'summary',
  uneven: 'grid',
  contents: 'link-contents',
  link: 'link-owner',
  parent: 'link-index',
  role: 'cycle',
  remap: 'remap',
  tabs: 'tabs',
  suspects: 'suspect',
  artifact: 'tag-in-artifact',
  dup: 'mcid',
  unowned: 'coverage',
})) {
  test(defect + ' triggers ' + id, async () => {
    const r = await scan(await synthetic(defect))
    assert.ok(by(r, id).count > 0, id)
    if (defect === 'contents') assert.equal(by(r, 'annotation-desc').status, 'clear')
  })
}
test('invalid bytes give no false verdict', async () =>
  await assert.rejects(() => scan(new Uint8Array([1, 2, 3]))))

// A regular, 7-column synthetic funding history. The negative controls retain
// valid local IDs, a rectangular grid, and all original text.
async function historyFixture(fault = '') {
  const doc = await PDFDocument.create(), ctx = doc.context, page = doc.addPage([792, 612])
  const reg = data => ctx.register(ctx.obj(data))
  const set = (ref, key, val) => ctx.lookup(ref).set(N(key), ctx.obj(val))
  const root = reg({Type:'StructTreeRoot'}), owners = [], operators = [], names = []
  doc.catalog.set(N('StructTreeRoot'), root)
  set(page.ref, 'Resources', {Font: {F:reg({Type:'Font', Subtype:'Type1', BaseFont:'Helvetica', Encoding:'WinAnsiEncoding'})}})
  const tag = (P, S, attr = {}) => reg({Type:'StructElem', P, S, Pg:page.ref, ...attr})
  const main = tag(root, 'Document'), title = tag(main, 'H1')
  const table = tag(main, 'Table', {A:{O:'Table', Summary:S('Funding line history')}})
  set(root, 'K', main)
  set(main, 'K', [title, table])
  const text = (ref, x, y, word) => {
    const id = owners.push(ref) - 1
    set(ref, 'K', id)
    operators.push('/Span <</MCID '+id+'>> BDC BT /F 10 Tf '+x+' '+y+' Td ('+word+') Tj ET EMC')
  }
  text(title, 55, 540, 'Highway Bridge Program Line Item')
  const rows = []
  const row = () => {
    const tr = tag(table, 'TR')
    rows.push(tr)
    const cells = []
    return (col, label, id, refs = [], span = 1) => {
      const A = {O:'Table', ColSpan:span}
      if (refs.length) A.Headers = refs.map(v => S(v))
      if (id) A.Scope = rows.length === 1 ? 'Column' : 'Row'
      const cell = tag(tr, id ? 'TH' : 'TD', {A})
      if (id) {
        set(cell, 'ID', S(id))
        names.push([id, cell])
      }
      cells.push(cell)
      set(tr, 'K', cells)
      text(cell, 40 + col * 95, 500 - rows.length * 25, label)
    }
  }
  const head = row()
  ;['Proj ID','Funds Src','Phase','Prior','30/31','Beyond','Total'].forEach((v,i) => head(i,v,'c'+i))
  const body = row()
  body(0,'TEST','p',['c0'])
  body(1,'Example','s',['c1','p','h'])
  body(2,'PE','h',['c2'])
  for (let i=3; i<=6; i++) {
    const year = fault === 'foreign-year' && i === 4 ? 3 : i
    body(fault === 'moved' && i === 4 ? 5 : i, i === 4 || i === 6 ? '-30' : '0', null, ['c'+year,'p','h','s'])
  }
  const note = row()
  note(0,'Test note',null,fault === 'note' ? ['p','h','c1'] : ['p','h','s'],5)
  note(5,'Total','t',['p','h'])
  note(6,'-30',null,['t','p','h','c6'])
  set(table, 'K', rows)
  set(root, 'IDTree', {Names:names.sort().flatMap(([id, ref]) => [S(id),ref])})
  set(root, 'ParentTree', {Nums:[0,owners]})
  set(page.ref, 'StructParents', 0)
  set(page.ref, 'Contents', ctx.register(ctx.flateStream(operators.join('\n'))))
  return doc.save()
}
test('history headers must match the exact project, phase, year and spanning note', async () => {
  for (const fault of ['', 'foreign-year', 'note']) {
    const r = await scan(await historyFixture(fault))
    assert.equal(r.stats.phaseRecords, 1)
    assert.equal(by(r,'headers').status, 'clear')
    assert.equal(by(r,'phase-context').count, fault ? 1 : 0)
  }
})
test('physical amount shifted to the wrong fiscal column is flagged for review', async () => {
  for (const fault of ['', 'moved']) {
    const r = await scan(await historyFixture(fault))
    assert.equal(r.stats.fiscalPositions, 5)
    assert.equal(by(r,'fiscal-alignment').count, fault ? 1 : 0)
  }
})
