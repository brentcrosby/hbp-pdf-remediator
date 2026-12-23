import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { defineConfig } from 'vite'

// PDF.js dynamically imports JS decoders by fixed name. The public Lump Sum
// pages use JBIG2 images behind OCR. A missing decoder produces a blank preview.
const root = dirname(fileURLToPath(import.meta.resolve('pdfjs-dist/package.json')))
const assets = new Map([
  'jbig2_nowasm_fallback.js', 'openjpeg_nowasm_fallback.js',
  'LICENSE_JBIG2', 'LICENSE_PDFJS_JBIG2', 'LICENSE_OPENJPEG', 'LICENSE_PDFJS_OPENJPEG'
].map(name => ['decoders/' + name, readFileSync(join(root, 'wasm', name))]))

export default defineConfig({
  base: './',
  // No WebSocket for hot reload. Keep the strict production CSP in dev.
  server: { hmr: false, ws: false },
  plugins: [{
    name: 'local-preview-decoders',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = req.url?.split('?')[0].slice(1)
        // Vite 8 imports its hot-reload client even with HMR disabled.
        // PDF.js only needs the dynamic import URL. Its decoder filenames
        // already include the .js extension and require no Vite query.
        if (path === '@vite/client') {
          res.setHeader('Content-Type', 'text/javascript')
          return res.end('export const injectQuery = path => path')
        }
        if (!assets.has(path)) return next()
        res.setHeader('Content-Type', path.endsWith('.js') ? 'text/javascript' : 'text/plain')
        res.end(assets.get(path))
      })
    },
    generateBundle() {
      for (const [fileName, source] of assets) {
        this.emitFile({ type: 'asset', fileName, source })
      }
    }
  }]
})
