import test from 'node:test'
import assert from 'node:assert/strict'
import { PDFString } from 'pdf-lib'
import { fixture } from './fixtures.js'
import { processPDF, inspect } from '../src/core.js'
import { load, save } from '../src/document.js'
import { get, N, list, decode, bin, readPage } from '../src/streams.js'

const privateWords = 'Fictional private layer or attachment'
async function edited(opts = {}) {
  const doc = await load(await fixture('line')), ctx = doc.context, cat = doc.catalog
  const text = PDFString.of(privateWords)
  const group = ctx.register(ctx.obj({ Type: 'OCG', Name: text }))
  const settings = opts.layer ? { OCGs: [group], D: { Name:text, BaseState:'ON', OFF:opts.off?[group]:[] } } : { OCGs:[], D:{Order:[]} }
  cat.set(N('OCProperties'), ctx.obj(settings))
  cat.set(N('Collection'),ctx.obj({}))
  cat.set(N('AF'),ctx.obj([]))
  cat.set(N('Names'),ctx.obj({EmbeddedFiles:{Kids:[{Names:[]}]}}))
  if (opts.layer || opts.named) {
    const page = doc.getPage(1), res = page.node.Resources()
    res.set(N('Properties'), ctx.obj({ Review:group, MC: { MCID: 32, Lang: PDFString.of('en-US') } }))
    const source = list(get(page.node,'Contents')).map(r => decode(ctx.lookup(r))).join('\n')
    const code = (opts.layer ? '/OC /Review BDC\n' : '') + (opts.named ? '/P /MC BDC\n' : '') +
      source + '\nEMC\n' + (opts.layer && opts.named ? 'EMC\n' : '')
    page.node.set(N('Contents'),ctx.register(ctx.flateStream(bin(code))))
  }
  if (opts.attachment) {
    if (!opts.portfolio) cat.delete(N('Collection'))
    const data = ctx.register(ctx.flateStream('existing payload', {Type:'EmbeddedFile'}))
    const file = ctx.register(ctx.obj({Type:'Filespec',F:text,UF:text,EF:{F:data}}))
    cat.set(N('Names'),ctx.obj({EmbeddedFiles:{Names:[text,file]}}))
    cat.set(N('AF'),ctx.obj([file]))
  }
  return save(doc)
}

test('empty catalog entries in a saved copy do not block Strip, Full or Repair', async () => {
  const src = await edited(), original = src.slice()
  const blank = await processPDF(src,{mode:'strip'})
  const full = await processPDF(src,{mode:'full'})
  assert.deepEqual(src,original)
  for (const r of [blank, full]) {
    assert.deepEqual(r.report.catalogChecks.emptyIndexesRemoved,
      ['OCProperties','Collection','AF','EmbeddedFiles'])
    const doc = await load(r.bytes)
    assert.equal(get(doc.catalog,'OCProperties'),undefined)
    assert.equal(get(get(doc.catalog,'Names'),'EmbeddedFiles'),undefined)
  }
  const tagged = await load(full.bytes)
  tagged.catalog.set(N('OCProperties'),tagged.context.obj({}))
  const repair = await processPDF(await save(tagged))
  assert.equal(repair.report.h1,1)
  assert.equal(repair.report.tables,1)
})

test('visible layers and namespaced properties stay in place without stale IDs', async () => {
  const src = await edited({layer:true,named:true})
  const d = await inspect(src)
  assert.equal(d.format,'line')
  assert.match(d.diagnostics.join(' '), /1 listed groups/)
  assert.doesNotMatch(d.diagnostics.join(' '), /Fictional|Example City|1,200|TEST-8199/)
  const base = await processPDF(src,{mode:'strip'})
  const full = await processPDF(base.bytes,{mode:'full'})
  const repair = await processPDF(full.bytes)
  for (const r of [base,full,repair]) {
    const doc = await load(r.bytes), page = doc.getPage(1)
    const props = get(page.node.Resources(),'Properties')
    assert.equal(get(get(props,'MC'),'MCID'),undefined)
    assert.equal(get(get(props,'Review'),'Name').decodeText(),privateWords)
    const code = decode(get(page.node,'Contents'))
    assert.match(code,/\/OC \/Review BDC/)
    assert.match(code,/\/Lang \(en-US\)/)
    assert.equal(readPage(page,1).layerEvents.length,2)
    assert.equal(r.report.catalogChecks.layerGroups,1)
    assert.equal(r.report.pdfUa1.identified,false)
  }
})

test('strip preserves hidden text layers while full tagging stops with a precise error', async () => {
  const src = await edited({layer:true,off:true})
  const stripped = await processPDF(src,{mode:'strip'})
  assert.equal(stripped.report.outputTags,0)
  await assert.rejects(processPDF(stripped.bytes,{mode:'full'}),/hidden or conditional layer/)
})

test('passive embedded payloads survive export while real portfolios are reported separately', async () => {
  const src = await edited({attachment:true})
  const base = await processPDF(src,{mode:'strip'})
  const full = await processPDF(base.bytes,{mode:'full'})
  for (const r of [base,full,await processPDF(full.bytes)]) {
    const doc = await load(r.bytes)
    const file = doc.context.lookup(list(get(doc.catalog,'AF'))[0])
    assert.equal(decode(get(get(file,'EF'),'F')),'existing payload')
    assert.equal(r.report.catalogChecks.attachmentsRetained,true)
    assert.equal(r.report.pdfUa1.identified,false)
  }
  const portfolio = await edited({attachment:true,portfolio:true})
  await assert.rejects(processPDF(portfolio,{mode:'strip'}), /portfolio/)
})
