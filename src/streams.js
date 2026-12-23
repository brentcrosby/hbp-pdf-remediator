// Read content operators without changing even high bytes inside PDF literal strings.
// The page interpreter is intentionally limited to simple horizontal WinAnsi fonts.
import { PDFArray, PDFName, PDFString, PDFHexString, PDFRawStream, decodePDFRawStream } from 'pdf-lib'
import { Font, Encodings } from '@pdf-lib/standard-fonts'
export const N = (k) => PDFName.of(k)
export const get = (obj, k) => obj?.lookup?.(N(k))
export const raw = (obj, k) => obj?.get?.(N(k))
export const list = (x) => (x instanceof PDFArray ? x.asArray() : x == null ? [] : [x])
export const bin = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0))
export function decode(stream) {
  if (!(stream instanceof PDFRawStream)) throw Error('Invalid or missing stream.')
  const b = decodePDFRawStream(stream).decode()
  if (b.length > 24 * 1024 * 1024) throw Error('A page stream exceeds the safe processing limit.')
  let out = ''
  for (let i = 0; i < b.length; i += 16384) out += String.fromCharCode(...b.subarray(i, i + 16384))
  return out
}
const space = /[\x00\t\r\n\f ]/,
  delim = /[\x00\t\r\n\f ()<>\[\]{}/%]/
const numeric = /^[-+]?(?:\d+\.?\d*|\.\d+)$/
export function* operators(s) {
  let i = 0
  function skip() {
    while (i < s.length) {
      if (space.test(s[i])) i++
      else if (s[i] === '%') {
        while (i < s.length && !/[\r\n]/.test(s[i])) i++
      } else break
    }
  }
  function token(depth = 0) {
    if (depth > 32) throw Error('Nested PDF operands exceed safe depth.')
    const start = i,
      c = s[i++]
    let items
    if (c === '(') {
      let level = 1
      while (i < s.length && level) {
        const ch = s[i++]
        if (ch === '\\') i++
        else if (ch === '(') level++
        else if (ch === ')') level--
      }
      if (level || i > s.length) throw Error('Unclosed PDF string.')
    } else if (c === '[' || (c === '<' && s[i] === '<')) {
      const end = c === '[' ? ']' : '>>'
      if (c === '<') i++
      items = []
      skip()
      while (i < s.length && !s.startsWith(end, i)) {
        items.push(token(depth + 1))
        skip()
      }
      if (i >= s.length) throw Error('Unclosed PDF array or dictionary.')
      i += end.length
    } else if (c === '<') {
      i = s.indexOf('>', i) + 1
      if (!i) throw Error('Unclosed PDF hex string.')
    } else {
      if (/[)\]>{}]/.test(c)) throw Error('Unexpected PDF delimiter.')
      while (i < s.length && !delim.test(s[i])) i++
    }
    return { start, end: i, raw: s.slice(start, i), items }
  }
  let args = []
  skip()
  while (i < s.length) {
    const t = token(),
      op = t.raw
    if (/^[(/<\[]/.test(op) || numeric.test(op) || ['true', 'false', 'null'].includes(op)) args.push(t)
    else {
      if (op === 'BI') throw Error('Inline images need manual inspection. No file was changed.')
      yield { op, args, start: args[0]?.start ?? t.start, end: i }
      args = []
    }
    skip()
  }
  if (args.length) throw Error('Trailing content operands.')
}
const identity = [1, 0, 0, 1, 0, 0]
function mul([a, b, c, d, e, f], [u, v, w, x, y, z]) {
  return [a * u + c * v, b * u + d * v, a * w + c * x, b * w + d * x, a * y + c * z + e, b * y + d * z + f]
}
const move = (m, x, y) => mul(m, [1, 0, 0, 1, x, y])
const win = new TextDecoder('windows-1252')
function simpleFont(dict) {
  const base = get(dict, 'BaseFont')?.decodeText()
  const widths = get(dict, 'Widths'),
    first = get(dict, 'FirstChar')?.asNumber() || 0
  if (
    !['/Type1', '/TrueType'].includes(String(get(dict, 'Subtype'))) ||
    String(get(dict, 'Encoding')) !== '/WinAnsiEncoding'
  )
    throw Error(
      'Unsupported font encoding. Only simple WinAnsi font layouts are eligible for template processing.'
    )
  const standard = !widths && /^Helvetica(-Bold)?$/.test(base) ? Font.load(base) : null
  const cmap = new Map(),
    unicode = get(dict, 'ToUnicode')
  if (unicode)
    for (const block of decode(unicode).matchAll(/beginbfchar([\s\S]*?)endbfchar/g))
      for (const [, a, b] of block[1].matchAll(/<([\da-f]{2})>\s*<([\da-f]{4})>/gi))
        cmap.set(parseInt(a, 16), String.fromCharCode(parseInt(b, 16)))
  return (b) => {
    const char = win.decode(Uint8Array.of(b)),
      code = char.codePointAt(0)
    const w =
      widths?.lookup(b - first)?.asNumber() ??
      (standard && Encodings.WinAnsi.canEncodeUnicodeCodePoint(code)
        ? standard.getWidthOfGlyph(Encodings.WinAnsi.encodeUnicodeCodePoint(code).name)
        : undefined)
    if (!Number.isFinite(w)) throw Error('Unknown font metrics. Cannot locate a text run safely.')
    return [cmap.get(b) ?? char, w / 1000]
  }
}
export function readPage(page, index, strip = false) {
  const { node } = page,
    ctx = node.context,
    resources = node.Resources(),
    fontDict = get(resources, 'Font')
  const fonts = new Map(),
    marks = [],
    stack = [],
    edits = [],
    runs = [],
    paint = []
  let markedCount = 0,
    block = 0,
    pathStart
  let st = { ctm: identity, tc: 0, tw: 0, tz: 1, leading: 0, size: 0, rise: 0, tr: 0 },
    line = identity,
    tm = line,
    bt = false
  const source = list(get(node, 'Contents'))
    .map((ref) => decode(ctx.lookup(ref)))
    .join('\n')
  const { width, height } = page.getSize()
  const previous = () => marks.findLast((m) => m.mcid != null)?.mcid
  const nextLine = (x, y) => {
    tm = line = move(line, x, y)
  }
  function show(token, code, start, end) {
    if (!st.font || !bt) throw Error('Text operation without a valid font or text object.')
    const seq = token.items || [token]
    let part = [],
      chunks = []
    for (const t of seq) {
      part.push(t)
      if (numeric.test(t.raw) && +t.raw <= -500 && part.length > 1) {
        chunks.push(part)
        part = []
      }
    }
    if (part.length) chunks.push(part)
    const replacements = []
    for (const group of chunks) {
      const m = mul(st.ctm, tm)
      let text = '',
        advance = 0
      for (const { raw: v } of group) {
        if (numeric.test(v)) {
          advance -= (+v * st.size * st.tz) / 1000
          continue
        }
        const str =
          v[0] === '(' ? PDFString.of(v.slice(1, -1)) : PDFHexString.of(v.slice(1, -1).replace(/\s/g, ''))
        for (const b of str.asBytes()) {
          const [ch, w] = st.font(b)
          text += ch
          advance += (w * st.size + st.tc + (b === 32 ? st.tw : 0)) * st.tz
        }
      }
      if (
        Math.abs(m[1]) > 0.01 ||
        Math.abs(m[2]) > 0.01 ||
        m[0] <= 0 ||
        m[3] <= 0 ||
        !Number.isFinite(advance + m[4] + m[5])
      )
        throw Error('Rotated or malformed text needs manual remediation.')
      const t = {
        page: index,
        x: m[4],
        y: height - m[5] - st.rise * m[3],
        height: m[3] * st.size,
        width: advance * m[0],
        text,
        old: previous(),
        invisible: st.tr === 3,
        block,
        index: runs.length
      }
      const cmd = chunks.length === 1 ? code : '[' + group.map((v) => v.raw).join(' ') + '] TJ'
      if (text.length) {
        runs.push(t)
        replacements.push({ t, cmd })
      } else replacements.push({ cmd })
      tm = move(tm, advance, 0)
    }
    edits.push({ start, end, replacements })
  }
  for (const { op, args, start, end } of operators(source)) {
    const a = args.map((t) => t.raw),
      num = a.map(Number),
      code = source.slice(start, end)
    if (!strip) {
      if (op === 'BT' || op === 'Do' || op === 'ET') block++
      if (op === 'm' || op === 're') pathStart ??= start
      if (op === 'n') pathStart = undefined
    }
    if (op === 'BDC' || op === 'BMC') {
      const props = args[1]?.items
      if (op === 'BDC' && !props)
        throw Error('Named content properties are unsupported. Inspect the source in Acrobat.')
      if (a[0] === '/OC') throw Error('Optional content layers require manual review.')
      const keep = []
      let mcid
      for (let j = 0; j < (props?.length || 0); j += 2) {
        const k = props[j].raw,
          v = props[j + 1]?.raw
        if (k === '/MCID') mcid = Number(v)
        else if (['/ActualText', '/Lang', '/E', '/Alt'].includes(k)) keep.push(k + ' ' + v)
      }
      if (mcid != null) markedCount++
      if (keep.length) block++
      marks.push({ mcid, keep: keep.length })
      edits.push({ start, end, replace: keep.length ? '/Span << ' + keep.join(' ') + ' >> BDC' : '' })
    } else if (op === 'EMC') {
      if (!marks.length) throw Error('Unbalanced marked content.')
      if (marks.at(-1).keep) block++
      edits.push({ start, end, replace: marks.pop().keep ? 'EMC' : '' })
    } else if (op === 'DP' || op === 'MP') throw Error('Marked content points require manual review.')
    else if (!strip)
      switch (op) {
        case 'q':
          stack.push({ ...st })
          break
        case 'Q':
          if (!stack.length) throw Error('Unbalanced graphics state.')
          st = stack.pop()
          break
        case 'cm':
          st.ctm = mul(st.ctm, num)
          break
        case 'BT':
          bt = true
          line = tm = identity
          break
        case 'ET':
          bt = false
          break
        case 'Tr':
          st.tr = num[0]
          break
        case 'Tf':
          if (!fonts.has(a[0])) fonts.set(a[0], simpleFont(get(fontDict, a[0].slice(1))))
          st.font = fonts.get(a[0])
          st.size = num[1]
          break
        case 'Tc':
          st.tc = num[0]
          break
        case 'Tw':
          st.tw = num[0]
          break
        case 'Ts':
          st.rise = num[0]
          break
        case 'Tz':
          st.tz = num[0] / 100
          break
        case 'TL':
          st.leading = num[0]
          break
        case 'Tm':
          tm = line = num
          break
        case 'TD':
          st.leading = -num[1]
          nextLine(...num)
          break
        case 'Td':
          nextLine(...num)
          break
        case 'T*':
          nextLine(0, -st.leading)
          break
        case '"':
          st.tw = num[0]
          st.tc = num[1]
          nextLine(0, -st.leading)
          show(args[2], code, start, end)
          break
        case "'":
          nextLine(0, -st.leading)
          show(args[0], code, start, end)
          break
        case 'TJ':
        case 'Tj':
          show(args[0], code, start, end)
          break
        case 'Do':
        case 'S':
        case 's':
        case 'f':
        case 'F':
        case 'f*':
        case 'B':
        case 'B*':
        case 'b':
        case 'b*': {
          const obj = { page: index, op, name: a[0], matrix: st.ctm, old: previous() }
          const from = op === 'Do' ? start : pathStart
          if (from == null || edits.at(-1)?.end > from) throw Error('Cannot isolate this drawing path.')
          obj.path = source.slice(from, end)
          paint.push(obj)
          edits.push({ start: from, end, replacements: [{ t: obj, cmd: obj.path }] })
          pathStart = undefined
          break
        }
        default:
          if (
            !'m l c v y h re W W* n w J j M d ri i CS cs SC SCN sc scn G g RG rg K k'.split(' ').includes(op)
          )
            throw Error('Unsupported PDF operator ' + op.slice(0, 16) + '. Review this layout manually.')
      }
  }
  if (marks.length || bt || stack.length) throw Error('Unbalanced page stream.')
  function render(wrap) {
    let out = '',
      last = 0
    for (const e of edits) {
      out += source.slice(last, e.start) + '\n'
      out += e.replace ?? e.replacements.map(({ t, cmd }) => (t ? wrap(t, cmd) : cmd)).join('\n')
      out += '\n'
      last = e.end
    }
    return bin(out + source.slice(last))
  }
  return { runs, paint, render, width, height, markedCount }
}
