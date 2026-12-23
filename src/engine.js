// Each job gets an isolated worker. No user-controlled URL or filename is sent.
// Structured clone keeps the original bytes usable by the preview.
function run(task, bytes, options, progress) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' })
    const finish = (error, output) => {
      clearTimeout(timer)
      worker.terminate()
      if (error) reject(new Error(error))
      else resolve(output)
    }
    const timer = setTimeout(
      () => finish('Processing took longer than 3 minutes. Check the size and complexity of this input.'),
      180000
    )
    worker.onerror = () =>
      finish('The local PDF worker stopped. Check available memory or try one file at a time.')
    worker.onmessage = ({ data }) => {
      if (data.progress != null) progress?.(data.progress, data.label)
      else finish(data.error, data.output)
    }
    worker.postMessage({ task, bytes, options })
  })
}
export const inspect = (bytes) => run('inspect', bytes)
export const processPDF = (bytes, options, progress) => run('processPDF', bytes, options, progress)
