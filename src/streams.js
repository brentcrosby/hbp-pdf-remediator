// Read content operators without changing even high bytes inside PDF literal strings.
// The page interpreter supports horizontal WinAnsi and verified 16-bit identity encodings.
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
// FileMaker uses an embedded DLIdent-H encoding. Verify that every 16-bit
// code maps to the same CID, rather than assuming this from a font name.
// Acrobat may use the built-in Identity-H encoding instead.
export function identityEncoding(encoding) {
  if (!(encoding instanceof PDFRawStream)) return String(encoding) === '/Identity-H'
  if (raw(encoding.dict, 'UseCMap') || (get(encoding.dict, 'WMode')?.asNumber() ?? 0) !== 0) return false
  const text = decode(encoding).replace(/%[^\r\n]*/g, '')
  if (/usecmap|begincidchar|beginnotdef|\/WMode\s+(?!0\b)/.test(text) ||
      text.split('begincodespacerange').length !== 2 ||
      !/\b1\s+begincodespacerange\s*<0000>\s*<ffff>\s*endcodespacerange/i.test(text)) return false
  let next = 0
  for (const [, count, body] of text.matchAll(/(\d+)\s+begincidrange([\s\S]*?)endcidrange/g)) {
    let ranges = 0
    const rest = body.replace(/<([a-f\d]{4})>\s*<([a-f\d]{4})>\s*(\d+)/gi, (_, a, b, cid) => {
      if (parseInt(a, 16) !== next || Number(cid) !== next || parseInt(b, 16) < next) return 'invalid'
      next = parseInt(b, 16) + 1
      ranges++
      return ''
    })
    if (rest.trim() || ranges !== Number(count)) return false
  }
  return next === 65536
}
function cidFont(dict) {
  const descendants = get(dict, 'DescendantFonts'), child = descendants?.lookup?.(0)
  const unicode = get(dict, 'ToUnicode')
  if (descendants?.size?.() !== 1 || !['/CIDFontType2', '/CIDFontType0'].includes(String(get(child, 'Subtype'))) ||
      !identityEncoding(get(dict, 'Encoding')) || !(unicode instanceof PDFRawStream) || raw(unicode.dict, 'UseCMap'))
    throw Error('Unsupported composite font. Expected horizontal two-byte identity mapping with ToUnicode.')
  const source = decode(unicode).replace(/%[^\r\n]*/g, '')
  if (/usecmap/.test(source)) throw Error('Inherited Unicode mappings require manual review.')
  const map = new Map()
  const add = (code, text) => {
    if (map.has(code) || !text.length) throw Error('Duplicate or missing CID mapping.')
    map.set(code, text)
  }
  for (const [, count, type, body] of source.matchAll(/(\d+)\s+beginbf(char|range)([\s\S]*?)endbf\2/g)) {
    let pairs = 0
    const rest = type === 'char' ?
      body.replace(/<([\da-f]{4})>\s*<((?:[\da-f]{4}){1,16})>/gi, (_, code, hex) => {
        add(parseInt(code, 16), String.fromCharCode(...hex.match(/..../g).map(s => parseInt(s, 16))))
        pairs++
        return ''
      }) :
      body.replace(/<([\da-f]{4})>\s*<([\da-f]{4})>\s*<([\da-f]{4})>/gi, (_, a, b, hex) => {
        const start = parseInt(a, 16), end = parseInt(b, 16), base = parseInt(hex, 16)
        if (start > end || base + end - start > 65535) return 'invalid'
        for (let i = start; i <= end; i++) add(i, String.fromCharCode(base + i - start))
        pairs++
        return ''
      })
    if (rest.trim() || pairs !== Number(count)) throw Error('Unsupported ToUnicode mapping.')
  }
  const widths = new Map(), w = get(child, 'W'), fallback = get(child, 'DW')?.asNumber() ?? 1000
  // Both PDF width encodings occur in HBP editions: start [widths...] and start end width.
  for (let i = 0; i < (w?.size() || 0);) {
    const start = w.lookup(i++)?.asNumber(), item = w.lookup(i++)
    const array = item instanceof PDFArray
    const end = array ? start + item.size() - 1 : item?.asNumber()
    const common = array ? 0 : w.lookup(i++)?.asNumber()
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start > end || end > 65535)
      throw Error('Invalid CID width range.')
    for (let cid = start; cid <= end; cid++) {
      const width = array ? item.lookup(cid - start)?.asNumber() : common
      if (!Number.isFinite(width) || widths.has(cid)) throw Error('Ambiguous CID width.')
      widths.set(cid, width)
    }
  }
  return Object.assign(code => {
    // Code zero in identity-encoded reports denotes the missing glyph.
    // Flag it in the decoded view. Its raw bytes remain in the original string.
    if (code === 0) return ['\ufffd', (widths.get(code) ?? fallback) / 1000]
    if (!map.has(code)) throw Error('A two-byte character lacks a ToUnicode mapping.')
    return [map.get(code), (widths.get(code) ?? fallback) / 1000]
  }, { twoByte: true })
}
function textFont(dict) {
  if (String(get(dict, 'Subtype')) === '/Type0') return cidFont(dict)
  const base = get(dict, 'BaseFont')?.decodeText()
  const widths = get(dict, 'Widths'),
    first = get(dict, 'FirstChar')?.asNumber() || 0
  if (
    !['/Type1', '/TrueType'].includes(String(get(dict, 'Subtype'))) ||
    String(get(dict, 'Encoding')) !== '/WinAnsiEncoding'
  )
    throw Error(
      'Unsupported font encoding. Expected WinAnsi or a supported two-byte identity mapping.'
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
export function readPage(page, index, strip = false, review = null) {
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
  const layerEvents = [], namedIds = new Set()
  const config = get(get(page.doc.catalog, 'OCProperties'), 'D')
  function hidden(group) {
    if (String(get(group, 'Type')) !== '/OCG') return true
    const inSet = k => list(get(config, k)).some(ref => ctx.lookup(ref) === group)
    if (inSet('OFF')) return true
    if (String(get(get(get(group, 'Usage'), 'View'), 'ViewState')) === '/OFF') return true
    const base = String(get(config, 'BaseState'))
    return (base === '/OFF' || base === '/Unchanged') && !inSet('ON')
  }
  const layerBoundary = tag => layerEvents.push([tag, runs.length, paint.length, strip ? position : 0])
  let position = 0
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
    if (marks.some(m => m.hidden))
      throw Error('A hidden or conditional layer contains text. Its reading order needs manual review.')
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
        advance = 0,
        inkEnd = 0
      const rewritten = []
      let changed = false
      for (const { raw: v, start: offset } of group) {
        if (numeric.test(v)) {
          rewritten.push(v)
          advance -= (+v * st.size * st.tz) / 1000
          continue
        }
        const str =
          v[0] === '(' ? PDFString.of(v.slice(1, -1)) : PDFHexString.of(v.slice(1, -1).replace(/\s/g, ''))
        const bytes = str.asBytes(), step = st.font.twoByte ? 2 : 1
        let from = 0
        const literal = end => '<' + Array.from(bytes.subarray(from,end), v => v.toString(16).padStart(2,'0')).join('') + '>'
        if (bytes.length % step) throw Error('Truncated two-byte character.')
        for (let i = 0; i < bytes.length; i += step) {
          const b = step === 2 ? bytes[i] * 256 + bytes[i + 1] : bytes[i]
          const [ch, w] = st.font(b)
          const shift = w * st.size + st.tc + (step === 1 && b === 32 ? st.tw : 0)
          let discard = false
          if (review?.missing(st.dict, b, ch)) {
            const dx = m[0] * st.tz
            const editable = st.tr === 0 && dx > 0 && st.size > 0 &&
              !marks.some(mark => mark.keep && !mark.layer) &&
              /^(?:Tj|TJ)$/.test(code.slice(-2)) && /^[\x00\ufffd-\uffff]$/.test(ch) &&
              Math.abs(shift/st.size) < 10
            discard = review.decide({
              id: [index, offset, i, b].join('-'), page: index + 1,
              x: m[4] + advance*m[0], y: height - m[5] - st.rise*m[3],
              height: m[3]*st.size, width: Math.max(1, dx*w*st.size),
              code: '0x' + b.toString(16).padStart(step*2,'0'), editable
            })
          }
          if (discard) {
            changed = true
            if (i > from) rewritten.push(literal(i))
            from = i + step
            // Replace only the missing glyph with the same advance. Small
            // TJ adjustments stay below the parser's table-column threshold.
            let delta = -1000*shift/st.size
            while (delta < -400) { rewritten.push('-400'); delta += 400 }
            rewritten.push(delta.toFixed(8))
          } else text += ch
          advance += shift * st.tz
        }
        if (!from) rewritten.push(v)
        else if (from < bytes.length) rewritten.push(literal(bytes.length))
        // A TJ displacement advances the next column without changing the
        // visual width of the preceding word or amount.
        if (bytes.length) inkEnd = advance
      }
      if (
        // Scanned HBP editions can have a small skew in invisible OCR text.
        Math.abs(m[1]) > (st.tr === 3 ? 0.04 * m[0] : 0.01) ||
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
        width: inkEnd * m[0],
        text,
        old: previous(),
        invisible: st.tr === 3,
        block,
        index: runs.length
      }
      const cmd = changed ? '[' + rewritten.join(' ') + '] TJ' : chunks.length === 1 ? code : '[' + group.map((v) => v.raw).join(' ') + '] TJ'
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
      const named = op === 'BDC' && !props && a[1]?.startsWith('/') ?
        get(get(resources, 'Properties'), a[1].slice(1)) : null
      if (op === 'BDC' && !props && !named)
        throw Error('A named layer or marked content property is unresolved.')
      // Optional content controls appearance independently of structure.
      // Keep both delimiters and the resource name in their original place.
      if (a[0] === '/OC') {
        if (op !== 'BDC' || raw(named, 'MCID') || props?.some(v => v.raw === '/MCID'))
          throw Error('A layer is combined with an unresolved structural association.')
        layerBoundary(code)
        marks.push({ layer:true, keep:true, hidden:!strip && hidden(named) })
        block++
        continue
      }
      const keep = []
      let mcid
      if (named) {
        if (raw(named, 'MCID')) {
          mcid = get(named, 'MCID')?.asNumber?.()
          if (!Number.isSafeInteger(mcid) || mcid < 0) throw Error('Invalid named MCID.')
          namedIds.add(named)
        }
        for (const k of ['ActualText', 'Lang', 'E', 'Alt']) {
          const v = get(named, k)
          if (v == null) continue
          if (!(v instanceof PDFHexString || v instanceof PDFString))
            throw Error('A named text property needs manual review.')
          keep.push('/' + k + ' ' + String(v))
        }
      }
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
      const mark = marks.pop()
      if (mark.keep) block++
      if (mark.layer) layerBoundary('EMC')
      else edits.push({ start, end, replace: mark.keep ? 'EMC' : '' })
    } else if (op === 'DP' || op === 'MP') throw Error('Marked content points require manual review.')
    else if (strip) position++
    else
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
          if (!fonts.has(a[0])) fonts.set(a[0], textFont(get(fontDict, a[0].slice(1))))
          st.dict = get(fontDict, a[0].slice(1))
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
  return { runs, paint, render, width, height, markedCount, layerEvents, namedIds }
}
