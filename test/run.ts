import { build_site } from '../scripts/build'
import { create_gpu_renderer, render_gpu } from '@gum-jsx/gpu'

// Importing the public backend must not create a canvas or initialize Wasm.
if (typeof render_gpu !== 'function' || typeof create_gpu_renderer !== 'function') {
  throw new Error('GPU package exports are missing')
}
console.log('ok - GPU package imports without a browser')

// Build the public API's browser check and the map example as ordinary consumers.
const result = await Bun.build({
  entrypoints: [new URL('./browser.html', import.meta.url).pathname], target: 'browser',
})
if (!result.success) throw new AggregateError(result.logs, 'GPU consumer build failed')
console.log('ok - GPU public API browser build')
await build_site()
console.log('ok - rendering lab browser build')
