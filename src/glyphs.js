import { PDFString, PDFHexString } from 'pdf-lib'
import { get, bin, decode } from './streams.js'
import { name, value } from './document.js'

// Narrow WinAnsi check. Only the embedded Microsoft Unicode BMP format-4
// cmap is used here. No browser or system font lookup or substitution.
function format4(font) {
  const fd = get(font, 'FontDescriptor')
  if (
    name(get(font, 'Subtype')) !== 'TrueType' ||
    name(get(font, 'Encoding')) !== 'WinAnsiEncoding' ||
    !((value(fd, 'Flags') || 0) & 32) ||
    !get(fd, 'FontFile2')
  )
    return
  const data = bin(decode(get(fd, 'FontFile2'))),
    d = new DataView(data.buffer)
  const short = (k) => d.getUint16(k),
    long = (k) => d.getUint32(k)
  const nt = short(4)
  if (nt > 2048) return
  for (let i = 0; i < nt; i++) {
    const t = 12 + 16 * i
    if (long(t) !== 0x636d6170) continue
    const base = long(t + 8)
    for (let j = 0; j < short(base + 2); j++) {
      const e = base + 4 + j * 8
      if (short(e) !== 3 || short(e + 2) !== 1) continue
      const pos = base + long(e + 4)
      if (short(pos) !== 4) continue
      const lim = pos + short(pos + 2),
        n = short(pos + 6) / 2
      if (!Number.isInteger(n) || n < 1 || lim > data.length || pos + 16 + 8 * n > lim) return
      const cache = new Map()
      return (code) => {
        if (cache.has(code)) return cache.get(code)
        let glyph = 0
        for (let k = 0; k < n; k++) {
          const end = pos + 14 + 2 * k
          if (short(end) < code) continue
          const start = short(end + 2 + 2 * n)
          if (code < start) break
          const delta = short(end + 2 + 4 * n),
            row = end + 2 + 6 * n,
            offset = short(row)
          if (offset === 0) glyph = (code + delta) & 65535
          else {
            const addr = row + offset + 2 * (code - start)
            if (addr + 2 > lim) throw Error('Invalid font offset')
            const raw = short(addr)
            if (raw) glyph = (raw + delta) & 65535
          }
          break
        }
        cache.set(code, glyph)
        return glyph
      }
    }
  }
}
export function glyphProbe(rule, stats) {
  const maps = new Map(),
    decoder = new TextDecoder('windows-1252')
  stats.checkedGlyphBytes = 0
  const bad = rule(
    'Fonts',
    'notdef-winansi',
    'WinAnsi glyph availability',
    '31-030',
    true,
    'Limited to nonsymbolic, embedded TrueType with a Windows Unicode format 4 cmap. A separate validator is required for other fonts.',
  )
  let skipped = false
  function show(font, token, where) {
    try {
      if (!maps.has(font)) maps.set(font, format4(font))
      const map = maps.get(font)
      if (!map) {
        skipped = true
        return
      }
      for (const part of token.items || [token]) {
        const v = part.raw
        if (!['(', '<'].includes(v[0])) continue
        const bytes = (
          v[0] === '(' ? PDFString.of(v.slice(1, -1)) : PDFHexString.of(v.slice(1, -1).replace(/\s/g, ''))
        ).asBytes()
        for (const b of bytes) {
          // WinAnsi bullet slots and glyph aliases.
          const cp =
            b < 128
              ? b
              : [127, 129, 141, 143, 144, 157].includes(b)
                ? 0x2022
                : b === 160
                  ? 32
                  : b === 173
                    ? 45
                    : decoder.decode(Uint8Array.of(b)).codePointAt(0)
          stats.checkedGlyphBytes++
          if (!map(cp)) bad(where + ' · byte 0x' + b.toString(16).padStart(2, '0') + ' · glyph index 0')
        }
      }
    } catch {
      skipped = true
    }
  }
  return {
    show,
    finish(partial) {
      if ((partial || skipped || !stats.checkedGlyphBytes) && !bad.record.count)
        bad.record.status = 'untested'
    },
  }
}
