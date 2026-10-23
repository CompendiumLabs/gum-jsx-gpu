import CanvasKitInit from 'canvaskit-wasm'
import type { CanvasKit, GrDirectContext, Surface, WebGLContextHandle } from 'canvaskit-wasm'
import wasm_url from 'canvaskit-wasm/bin/canvaskit.wasm' with { type: 'file' }
import type { Fragment } from '@gum-jsx/core'
import type { PreparedRender, Renderer } from './renderer'
import { record_fragment } from './canvaskit-drawing'

// One engine and WebGL context per renderer; samples own only their fresh picture.
class CanvasKitRenderer implements Renderer {
  readonly id = 'canvaskit'
  readonly label = 'CanvasKit'
  readonly preparation = 'Skia picture recording'
  readonly mounting = 'Picture playback + WebGL submission'
  private kit?: CanvasKit
  private context?: GrDirectContext
  private handle?: WebGLContextHandle
  private surface?: Surface
  private canvas = document.createElement('canvas')
  private ratio = 1
  private info: Record<string, unknown> = { version: '0.42.0', backend: 'WebGL2' }

  // Load Wasm and allocate the drawing surface before collecting timed samples.
  async initialize(fragment: Fragment) {
    if (!this.kit) {
      const start = performance.now()
      this.kit = await CanvasKitInit({ locateFile: () => wasm_url })
      this.info.engine_init_ms = performance.now() - start
    }
    const kit = this.kit
    const ratio = window.devicePixelRatio || 1
    const width = Math.ceil(fragment.size.width * ratio)
    const height = Math.ceil(fragment.size.height * ratio)
    const start = performance.now()
    if (!this.context) {
      const handle = kit.GetWebGLContext(this.canvas, {
        majorVersion: 2, alpha: 1, antialias: 0, stencil: 1, preserveDrawingBuffer: 0,
      })
      if (handle <= 0) throw new Error('CanvasKit needs WebGL2; no software fallback is used.')
      this.handle = handle
      const context = kit.MakeWebGLContext(handle)
      if (!context) { this.dispose(); throw new Error('CanvasKit could not create a GPU context') }
      this.context = context
      const gl = this.canvas.getContext('webgl2')!
      const debug = gl.getExtension('WEBGL_debug_renderer_info')
      this.info.renderer = gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER)
      this.canvas.addEventListener('webglcontextlost', event => event.preventDefault())
    }
    if (this.canvas.getContext('webgl2')!.isContextLost()) {
      throw new Error('WebGL context lost. Reload the page to recreate the renderer.')
    }
    if (!this.surface || this.canvas.width !== width || this.canvas.height !== height) {
      this.surface?.delete()
      this.surface = undefined
      this.canvas.width = width
      this.canvas.height = height
      this.surface = kit.MakeOnScreenGLSurface(this.context, width, height, kit.ColorSpace.SRGB) ?? undefined
      if (!this.surface) throw new Error('CanvasKit could not allocate a GPU surface at this size')
      this.info.surface_init_ms = performance.now() - start
    }
    this.ratio = ratio
    this.canvas.style.width = `${fragment.size.width}px`
    this.canvas.style.height = `${fragment.size.height}px`
    this.info.backing_width = width
    this.info.backing_height = height
  }

  // Recording is CPU work. Playback and flush submit the picture to the GPU.
  prepare(fragment: Fragment): PreparedRender {
    const kit = this.kit, surface = this.surface
    if (!kit || !surface) throw new Error('Initialize CanvasKit before preparing a render')
    const { picture, skipped_text } = record_fragment(kit, fragment)
    this.info.skipped_text_runs = skipped_text
    let disposed = false
    return {
      mount: host => {
        if (host.firstElementChild !== this.canvas) host.replaceChildren(this.canvas)
        const canvas = surface.getCanvas()
        canvas.clear(kit.TRANSPARENT)
        canvas.save()
        canvas.scale(this.ratio, this.ratio)
        canvas.drawPicture(picture)
        canvas.restore()
        surface.flush()
      },
      dispose() {
        if (!disposed) { picture.delete(); disposed = true }
      },
    }
  }

  details() { return { ...this.info } }

  // Explicit teardown also releases Emscripten's reference to the WebGL context.
  dispose() {
    this.surface?.delete()
    this.surface = undefined
    this.context?.releaseResourcesAndAbandonContext()
    this.context?.delete()
    this.context = undefined
    if (this.handle !== undefined) this.kit?.deleteContext(this.handle)
    this.handle = undefined
    this.canvas.getContext('webgl2')?.getExtension('WEBGL_lose_context')?.loseContext()
    this.canvas.remove()
  }
}

export const canvaskit_renderer = new CanvasKitRenderer()
