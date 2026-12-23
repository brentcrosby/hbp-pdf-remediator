import { inspect, processPDF } from './core.js'
self.onmessage = async ({ data: { task, bytes, options } }) => {
  try {
    const output =
      task === 'inspect'
        ? await inspect(bytes)
        : await processPDF(bytes, options, (progress, label) => self.postMessage({ progress, label }))
    self.postMessage({ output }, output.bytes ? [output.bytes.buffer] : [])
  } catch (e) {
    self.postMessage({ error: e.message || 'This PDF could not be processed safely.' })
  }
}
