// Run after npm run build. This targets the exact Vite/PDF.js versions in
// package-lock.json. Stop on changed asset layouts rather than ship a broken
// worker or silently fall back to a network load.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const dest = resolve(process.argv[2] || 'PDF-Remediator.html')
const dist = process.argv[3] ? resolve(process.argv[3]) : join(root, 'dist')
const read = name => readFileSync(join(dist, name), 'utf8').replace(/\r\n?/g, '\n')
function asset(regex) {
  const matches = readdirSync(join(dist, 'assets')).filter(name => regex.test(name))
  if (matches.length !== 1) throw Error('Expected exactly one asset for ' + regex)
  return matches[0]
}
function once(source, match, replacement) {
  let count = 0
  const out = source.replace(match, (...args) => {
    count++
    return typeof replacement === 'function' ? replacement(...args) : replacement
  })
  if (count !== 1) throw Error('Unexpected build output for ' + match)
  return out
}
const worker = asset(/^worker-[\w-]+\.js$/)
const preview = asset(/^pdf\.worker\.min-[\w-]+\.mjs$/)
const main = asset(/^index-[\w-]+\.js$/)
const style = asset(/^index-[\w-]+\.css$/)
const font = asset(/\.woff2$/)
const b64 = data => Buffer.from(data).toString('base64')

// Keep PDF.js's two JS fallback decoders in the preview worker. This removes
// the directory-based import, which cannot resolve under an opaque blob URL.
// Each decoder is a single default-exported factory with its own local scope.
const decoders = ['jbig2_nowasm_fallback.js', 'openjpeg_nowasm_fallback.js'].map(name => {
  const factory = once(read('decoders/' + name), /export default function /g, 'function ')
  return JSON.stringify(name) + ':{default:' + factory + '\n}'
})
const previewModule = '/* Offline packaging: classic worker with inline JS image decoders. */\n' +
  'const __hbpDecoders={' + decoders.join(',') + '};\n' +
  once(read('assets/' + preview),
    /import\(\s*(?:\/\*[^*]+\*\/\s*)*`\$\{WasmImage\.#[\w$]+\}\$\{this\._noWasmFilename\}`\)/g,
    '__hbpDecoders[this._noWasmFilename]')
// Chromium rejects module workers initiated by file: in some configurations.
// Both built workers are self-contained. Keep the global registration that
// PDF.js uses for a real worker and remove only the module entry point.
const previewSource = '"use strict";\n' + once(previewModule, /export\{WorkerMessageHandler\};/g, '')
  .replaceAll('import.meta.url', 'self.location.href')
if (/\bimport\s*\(/.test(previewSource)) throw Error('Unexpected external preview dependency')

// Install immutable, document-local script blobs before the UI initializes.
// Keep the CSP for the document itself restricted to the exact inline module.
// Bypass PDF.js's cross-origin wrapper only for our own preview worker.
// The wrapper tries to import a blob from a second module on file: origins.
let script = `const __hbpURL=b64=>URL.createObjectURL(new Blob([
  Uint8Array.from(atob(b64), c=>c.charCodeAt(0))
],{type:"text/javascript"}));
const __hbpPreview=__hbpURL("${b64(previewSource)}");
const __hbpProcess=__hbpURL("${b64(read('assets/' + worker))}");
` + read('assets/' + main)
for (const [name, variable] of [[preview, '__hbpPreview'], [worker, '__hbpProcess']]) {
  const pattern = new RegExp('new URL\\([`"\'](?:\\./)?' + name.replaceAll('.', '\\.') +
    '[`"\'],import\\.meta\\.url\\)\\.href', 'g')
  script = once(script, pattern, variable)
}
script = once(script,
  /function [\w$]+\(([\w$]+)\)\{(?=if\(![\w$]+\(window\.location,\1\)\)\{let [\w$]+=`await import\()/g,
  (prefix, src) => prefix + 'if(' + src + '===__hbpPreview)return ' + src + ';')
let converted = 0
script = script.replace(/(new Worker\([^;]{1,150}?,)\{type:`module`\}\)/g, (_, prefix) => {
  converted++
  return prefix + '{type:"classic"})'
})
if (converted < 2 || /new Worker\([^;]{1,200}\{type:`module`/.test(script)) {
  throw Error('Unexpected module worker registration')
}
if (/<\/script|<!--|\u0000/i.test(script)) throw Error('Unexpected HTML delimiter in application script')
const fontUri = 'data:font/woff2;base64,' + b64(readFileSync(join(dist, 'assets', font)))
const css = once(read('assets/' + style), /url\(["']?\.\/[\w.-]+\.woff2["']?\)/g, 'url(' + fontUri + ')')
if (/url\((?!data:|#)|@import|<\/style/i.test(css)) throw Error('Unexpected style dependency')
const hash = createHash('sha256').update(script).digest('base64')
const csp = [
  "default-src 'none'", "base-uri 'none'", "object-src 'none'", "form-action 'none'",
  "connect-src 'none'", 'worker-src blob:', 'font-src data: blob:', 'img-src data: blob:',
  "style-src 'unsafe-inline'", "script-src 'sha256-" + hash + "'"
].join('; ')
let html = once(read('index.html'), /<meta http-equiv="Content-Security-Policy" content="[^"]*">/gi,
  '<meta http-equiv="Content-Security-Policy" content="' + csp + '">')
html = once(html, /<link rel="stylesheet"[^>]*href="\.\/assets\/index-[\w-]+\.css">/g, '<style>' + css + '</style>')
html = once(html, /<script type="module"[^>]*src="\.\/assets\/index-[\w-]+\.js"><\/script>/g,
  '<script type="module">' + script + '</script>')
if (/<(?:link|script)[^>]+(?:src|href)="(?!data:)/i.test(html)) throw Error('Unexpected external asset')
const notices = join(root, 'THIRD-PARTY.txt')
if (existsSync(notices)) {
  const text = [join(root, 'LICENSE'), notices].filter(file => existsSync(file))
    .map(file => readFileSync(file, 'utf8')).join('\n\n').replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  html = once(html, /<\/body>/g, '<template id="third-party-notices"><pre>' + text + '</pre></template>\n</body>')
} else {
  console.warn('THIRD-PARTY.txt was not found. Add licensing notices before distribution.')
}
writeFileSync(dest, html)
console.log('Created ' + dest + ' (' + Buffer.byteLength(html) + ' bytes)')
