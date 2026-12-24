import { PDFArray, PDFRawStream, PDFString, PDFHexString } from 'pdf-lib'
import { get, bin, decode, identityEncoding } from './streams.js'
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

// An explicit identity CIDToGIDMap makes the two-byte code the glyph ID only
// after checking the encoding CMap too. Unicode text is not a glyph index.
// Validate the sfnt directory and maxp bound. Outline validity and rendering
// remain outside this check, including legitimately blank space glyphs.
function glyphMap(font) {
  if (String(get(font, 'Subtype')) !== '/Type0') {
    const win = format4(font)
    return win && { win }
  }
  const descendants = get(font, 'DescendantFonts'), encoding = get(font, 'Encoding')
  if (!(descendants instanceof PDFArray) || descendants.size() !== 1) return
  const child = descendants.lookup(0)
  if (String(get(child, 'Subtype')) !== '/CIDFontType2' ||
      String(get(child, 'CIDToGIDMap')) !== '/Identity') return
  if (encoding instanceof PDFRawStream &&
      !['/DLIdent-H', '/Identity-H'].includes(String(get(encoding.dict, 'CMapName')))) return
  if (!identityEncoding(encoding)) return
  const program = get(get(child, 'FontDescriptor'), 'FontFile2')
  if (!(program instanceof PDFRawStream)) return
  const data = new DataView(bin(decode(program)).buffer)
  if (data.byteLength < 12 || data.getUint32(0) !== 0x00010000) return
  const tables = data.getUint16(4), end = 12 + tables * 16
  if (tables > 2048 || end > data.byteLength) return
  const seen = new Set()
  let limit
  for (let t = 12; t < end; t += 16) {
    const tag = data.getUint32(t), offset = data.getUint32(t + 8), length = data.getUint32(t + 12)
    if (seen.has(tag) || offset < end || offset % 4 || offset + length > data.byteLength) return
    seen.add(tag)
    if (tag !== 0x6d617870) continue // maxp
    if (length !== 32 || data.getUint32(offset) !== 0x00010000) return
    limit = data.getUint16(offset + 4)
  }
  if (limit) return { limit }
}

export function glyphProbe(rule, stats) {
  const maps = new Map(),
    decoder = new TextDecoder('windows-1252')
  stats.checkedGlyphBytes = 0
  const bad = rule(
    'Fonts',
    'notdef-winansi',
    'TrueType glyph availability',
    '31-030',
    true,
    'Checks embedded WinAnsi TrueType with a Windows Unicode format 4 cmap and glyph ID bounds for verified two-byte identity TrueType fonts. Validate complete font programs separately.',
  )
  let skipped = false
  function show(font, token, where) {
    try {
      if (!maps.has(font)) maps.set(font, glyphMap(font))
      const map = maps.get(font)
      if (!map) {
        skipped = true
        return
      }
      for (const part of token.items || [token]) {
        const v = part.raw
        if (!['(', '<'].includes(v[0])) {
          if (!Number.isFinite(Number(v))) skipped = true
          continue
        }
        if (v[0] === '<' && !/^<[\da-f\s]*>$/i.test(v)) {
          skipped = true
          continue
        }
        const bytes = (
          v[0] === '(' ? PDFString.of(v.slice(1, -1)) : PDFHexString.of(v.slice(1, -1).replace(/\s/g, ''))
        ).asBytes()
        if (map.limit) {
          if (bytes.length % 2) skipped = true
          for (let i = 0; i + 1 < bytes.length; i += 2) {
            const gid = bytes[i] * 256 + bytes[i + 1]
            stats.checkedGlyphBytes += 2
            if (gid === 0) bad(where + ' · glyph index 0 (.notdef)')
            else if (gid >= map.limit) bad(where + ' · glyph index ' + gid + ' exceeds the maximum ' + (map.limit - 1))
          }
          continue
        }
        for (const b of bytes) {
          // WinAnsi bullet slots and glyph aliases.
          const cp = winCode(b, decoder)
          stats.checkedGlyphBytes++
          if (!map.win(cp)) bad(where + ' · byte 0x' + b.toString(16).padStart(2, '0') + ' · glyph index 0')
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

function winCode(b, decoder) {
  return b < 128
    ? b
    : [127, 129, 141, 143, 144, 157].includes(b)
      ? 0x2022
      : b === 160
        ? 32
        : b === 173
          ? 45
          : decoder.decode(Uint8Array.of(b)).codePointAt(0)
}

// Keep review candidates separate from the downloadable report. The key
// identifies an occurrence in the immutable source, never a global replace.
export function glyphReview(ids, automatic = false) {
  const maps = new Map(), decoder = new TextDecoder('windows-1252')
  const pending = [], removed = [], wanted = new Set(ids)
  const candidates = []
  return { pending, removed, wanted, candidates,
    missing(font, b, ch) {
      if (!maps.has(font)) {
        try { maps.set(font, glyphMap(font)) } catch { maps.set(font, null) }
      }
      const map = maps.get(font)
      return /[\x00\ufffd-\uffff]/.test(ch) || (map && (map.limit ?
        b === 0 || b >= map.limit : !map.win(winCode(b, decoder))))
    },
    decide(candidate) {
      const {x, y, width, height} = candidate
      const eligible = candidate.editable && x >= 0 && y >= 0 && x + width <= 792 &&
        y <= 612 && width > 0 && height > 0 && Number.isFinite(height)
      const deleted = wanted.delete(candidate.id) || (automatic && eligible)
      candidates.push({...candidate, editable: eligible, deleted})
      if (!deleted) {
        pending.push(candidate)
        return false
      }
      if (!eligible) throw Error('This character needs manual review.')
      const {page, code} = candidate
      removed.push({page, x, y, code})
      return true
    }
  }
}
