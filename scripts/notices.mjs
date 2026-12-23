import { readFileSync, writeFileSync, readdirSync } from 'node:fs'
const packages = [
  'pdf-lib',
  '@pdf-lib/standard-fonts',
  '@pdf-lib/upng',
  'pako',
  'tslib',
  'fflate',
  'saxes',
  'xmlchars',
  'pdfjs-dist',
  '@fontsource-variable/inter'
]
const chunks = []
for (const id of packages) {
  const dir = 'node_modules/' + id
  const pkg = JSON.parse(readFileSync(dir + '/package.json'))
  chunks.push(id + ' ' + pkg.version + ' (' + pkg.license + ')')
  if (id === 'saxes') chunks.push(readFileSync('scripts/saxes-license.txt', 'utf8'))
  for (const item of readdirSync(dir).filter((x) => /^(license|copyrightnotice|notice)(\.|$)/i.test(x))) {
    chunks.push(readFileSync(dir + '/' + item, 'utf8'))
  }
}
for (const id of ['LICENSE_JBIG2', 'LICENSE_PDFJS_JBIG2', 'LICENSE_OPENJPEG', 'LICENSE_PDFJS_OPENJPEG']) {
  chunks.push(id + '\n' + readFileSync('node_modules/pdfjs-dist/wasm/' + id, 'utf8'))
}
writeFileSync('THIRD-PARTY.txt', chunks.join('\n\n').replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, ''))
