// Generated on demand. No report bytes, agencies or project data are bundled.
import { PDFDocument, PDFName, PDFString, StandardFonts, moveTo, lineTo, stroke, setLineWidth } from 'pdf-lib'

export async function fixture(format = 'lump', { totalOffset = 0 } = {}) {
  if (!['lump', 'line', 'item'].includes(format)) throw new TypeError('Choose lump, item or line.')
  const lump = format === 'lump'
  const doc = await PDFDocument.create()
  const regular = await doc.embedFont(StandardFonts.Helvetica)
  const bold = await doc.embedFont(StandardFonts.HelveticaBold)
  const put = (page, text, x, y, size = 8, font = regular) => {
    page.drawText(text, { x, y: page.getHeight() - y, size, font })
  }
  const title = '2030/31-2035/36 Highway Bridge Program'
  const intro = 'Synthetic ' + (lump ? 'lump sum backup' : format === 'item' ? 'lump sum item' : 'line item') + ' report for accessibility testing.'
  const cover = doc.addPage([792, 612])
  put(cover, title, 270, 88, 14, bold)
  put(cover, intro, 74, 115, 10)
  put(cover, '8/7/2030, 8:45 AM', 360, 148, 10)
  put(cover, 'Notes:', 98, 173, 10)
  put(cover, '1)', 133, 173, 10)
  put(cover, 'Read the project test guide.', 151, 173, 10)
  const uri = 'https://example.org/bridge-guide'
  put(cover, uri, 151, 199, 10)
  const link = doc.context.register(doc.context.obj({
    Type: 'Annot', Subtype: 'Link', P: cover.ref,
    Rect: [151, 411, 151 + regular.widthOfTextAtSize(uri, 10), 422],
    Border: [0, 0, 0], A: { Type: 'Action', S: 'URI', URI: PDFString.of(uri) }
  }))
  cover.node.set(PDFName.of('Annots'), doc.context.obj([link]))
  put(cover, 'Page 1', 715, 594)
  const page = doc.addPage([792, 612])
  put(page, title, 270, 28, 14, bold)
  if (format === 'item') {
    put(page, '9999', 120, 50, 10)
    put(page, 'Example Metropolitan Planning Organization', 203, 50, 10, bold)
    put(page, 'Number of Projects:', 107, 67, 10)
    put(page, '3', 200, 67, 10)
    put(page, 'Project Costs to be programmed under construction:', 59, 92, 10, bold)
    const cols = ['Prior', '30/31', '31/32', '32/33', '33/34', '34/35', '35/36', 'Beyond', 'Total']
    const data = [
      ['Fed $', 1200, null, 400, null, null, null, null, null, 1600],
      ['Local Match', null, 125, null, null, null, null, null, 80, 205],
      ['LSSRP Bond', null, null, null, 2000, null, null, null, null, 2000],
      ['Local AC', 100, -100, null, null, null, null, null, null, 0],
      ['Total', 1300, 25, 400, 2000, null, null, null, 80, 3805]
    ]
    cols.forEach((s,i) => put(page, s, 199 + 64*i, 105))
    data.forEach(([label, ...values],r) => {
      const y = 122 + r*17
      put(page, label, 159 - regular.widthOfTextAtSize(label, 8), y)
      values.forEach((value,i) => {
        if (value == null) return
        const s = value.toLocaleString('en-US')
        put(page, s, 226 + 64*i - regular.widthOfTextAtSize(s, 8), y)
      })
    })
    put(page, 'Page 2', 715, 594)
    return doc.save()
  }
  put(page, intro, 74, 44, 10)
  put(page, 'District: 99   County: Example', 52, 72, 10)
  put(page, 'Responsible Agency', 27, 88, 10)
  put(page, 'Example City', 35, 108)
  put(page, 'Replace the fictional footbridge over Test Creek.', 217, 108)
  if (lump) {
    put(page, 'HBP-ID', 177, 88)
    put(page, 'Project Description', 218, 88)
    put(page, '8172', 190, 108)
    put(page, 'Project#:', 726, 140)
    put(page, '8199(207)', 726, 154)
  } else {
    put(page, 'Fed Proj:', 227, 122)
    put(page, 'TEST-8199(207)', 265, 122)
  }
  const years = Array.from({ length: 6 }, (_, i) => (30 + i) + '/' + (31 + i))
  const labels = ['Prior', ...years, 'Beyond', 'Total']
  const x = i => (lump ? 167 : 203) + 64 * i
  put(page, 'Phase Summary:', lump ? 27 : 63, 140, 8, bold)
  labels.forEach((s, i) => {
    put(page, s, x(i), 140)
    if (!lump) put(page, s, x(i), 88)
  })
  const data = [
    ['PE', 1200, -125, null, 125, null, null, null, null, 1200],
    ['R/W', null, 0, null, 400, null, null, null, null, 400],
    ['CON', null, null, null, null, null, null, null, 8800, 8800 + totalOffset]
  ]
  const sums = labels.map((_, c) => {
    const entries = data.map(row => row[c + 1]).filter(v => v != null)
    return entries.length ? entries.reduce((a, b) => a + b) : null
  })
  data.push(['Total', ...sums])
  data.forEach(([label, ...values], r) => {
    const y = 155 + 14 * r
    put(page, label, lump ? 108 : 142, y)
    values.forEach((value, i) => {
      if (value == null) return
      const s = value.toLocaleString('en-US')
      put(page, s, x(i) + 27 - regular.widthOfTextAtSize(s, 8), y)
    })
  })
  page.pushOperators(setLineWidth(0.5), moveTo(25, 468), lineTo(750, 468), stroke())
  put(page, 'Page 2', 715, 594)
  return doc.save()
}
