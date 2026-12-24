import test from 'node:test'
import assert from 'node:assert/strict'
import { PDFContext } from 'pdf-lib'
import { operators } from '../src/streams.js'
import { glyphProbe } from '../src/glyphs.js'

// Exercise only the sfnt directory and maxp table the probe reads. This is
// a binary test fragment in memory, never a font used for rendering.
function sfnt(limit = 258) {
  const data = new DataView(new ArrayBuffer(60))
  data.setUint32(0, 0x00010000)
  data.setUint16(4, 1)
  data.setUint32(12, 0x6d617870)
  data.setUint32(20, 28)
  data.setUint32(24, 32)
  data.setUint32(28, 0x00010000)
  data.setUint16(32, limit)
  return data
}

function font({ program = sfnt(), cmap = '', start = 0, subtype = 'CIDFontType2',
  gidMap = 'Identity', encoding = 'Identity-H', vertical = false } = {}) {
  const ctx = PDFContext.create()
  const map = cmap ? ctx.flateStream(
    '1 begincodespacerange <0000> <FFFF> endcodespacerange\n' +
    '1 begincidrange <0000> <FFFF> ' + start + ' endcidrange',
    { CMapName: cmap, WMode: vertical ? 1 : 0 }
  ) : encoding
  const descendant = ctx.obj({
    Subtype: subtype, CIDToGIDMap: gidMap,
    FontDescriptor: program && { FontFile2: ctx.flateStream(new Uint8Array(program.buffer)) }
  })
  return ctx.obj({ Subtype: 'Type0', DescendantFonts: [ctx.register(descendant)], Encoding: map })
}

function check(input, source, partial = false) {
  const stats = {}, record = { count: 0, status: 'clear', examples: [] }
  const rule = (_, id) => {
    assert.equal(id, 'notdef-winansi')
    return Object.assign(where => {
      record.status = 'issue'
      record.count++
      record.examples.push(where)
    }, { record })
  }
  const probe = glyphProbe(rule, stats)
  for (const {args} of operators(source)) probe.show(input, args.at(-1), 'Page 4')
  probe.finish(partial)
  return { ...record, ...stats }
}

for (const label of ['Identity-H', 'DLIdent-H']) {
  test(label + ' checks both bytes of each glyph across literal, hex and spaced TJ strings', () => {
    const f = font({ cmap: label === 'DLIdent-H' ? label : '' })
    const ok = check(f, String.raw`[<00 01> -50 (\001\000) 32 <0101>] TJ`)
    assert.equal(ok.status, 'clear')
    assert.equal(ok.checkedGlyphBytes, 6)
    const bad = check(f, '<0000 0101 0102 ffff> Tj')
    assert.equal(bad.status, 'issue')
    assert.equal(bad.count, 3)
    assert.equal(bad.checkedGlyphBytes, 8)
    assert.match(bad.examples[0], /Page 4 .*glyph index 0/)
    assert.match(bad.examples[1], /glyph index 258 .*257/)
    assert.match(bad.examples[2], /glyph index 65535/)
  })
}

test('unsupported, vertical or non-identity mappings never pass on valid-looking bytes', () => {
  for (const opts of [{cmap:'DLIdent-H', start:1}, {cmap:'DLIdent-H', vertical:true},
    {cmap:'Unknown'}, {encoding:'Identity-V'}, {gidMap:'Other'}, {gidMap:null},
    {subtype:'CIDFontType0'}, {program:null}]) {
    assert.equal(check(font(opts), '<0001> Tj').status, 'untested')
  }
  assert.equal(check(font(), '<0001> Tj', true).status, 'untested')
  assert.equal(check(font(), '[<0001> <02> <01>] TJ').status, 'untested')
  assert.equal(check(font(), '<0001> Tj <GGGG> Tj').status, 'untested')
  assert.equal(check(font(), '<0000> Tj <02> Tj').status, 'issue')
})

test('unsupported or truncated font programs leave the glyph check untested', () => {
  for (const [offset, value] of [[0,0x4f54544f], [4,0x00020000], [12,0], [20,0], [20,40],
    [24,6], [28,0x00005000], [32,0]]) {
    const program = sfnt()
    program.setUint32(offset, value)
    assert.equal(check(font({program}), '<0001> Tj').status, 'untested')
  }
})
