import { create_gpu_renderer } from '@gum-jsx/gpu'
import type { GpuRenderer } from '@gum-jsx/gpu'
import type { Fragment } from '@gum-jsx/core'
import wasm_url from 'canvaskit-wasm/bin/canvaskit.wasm' with { type: 'file' }
import type { PreparedRender, Renderer } from './renderer'

// Adapt the public backend to the lab's separate recording/submission timers.
class CanvasKitRenderer implements Renderer {
  readonly id = 'canvaskit'
  readonly label = 'CanvasKit'
  readonly preparation = 'Skia picture recording'
  readonly mounting = 'Picture playback + WebGL submission'
  private canvas = document.createElement('canvas')
  private renderer?: GpuRenderer
  private setup_ms = 0
  private surface_ms = 0

  // Keep engine/context creation and surface allocation outside benchmark samples.
  async initialize(fragment: Fragment) {
    if (!this.renderer) {
      const start = performance.now()
      this.renderer = await create_gpu_renderer(this.canvas, { wasm_url })
      this.setup_ms = performance.now() - start
    }
    const previous = this.renderer.info
    const start = performance.now()
    this.renderer.resize(fragment.size)
    const next = this.renderer.info
    if (previous.backing_width !== next.backing_width || previous.backing_height !== next.backing_height) {
      this.surface_ms = performance.now() - start
    }
  }

  prepare(fragment: Fragment): PreparedRender {
    if (!this.renderer) throw new Error('Initialize CanvasKit before preparing a render')
    const frame = this.renderer.prepare(fragment)
    return {
      mount: host => {
        if (host.firstElementChild !== this.canvas) host.replaceChildren(this.canvas)
        frame.draw()
      },
      dispose: () => frame.dispose(),
    }
  }

  details() {
    return { ...this.renderer?.info, renderer_init_ms: this.setup_ms, surface_init_ms: this.surface_ms }
  }

  dispose() {
    this.renderer?.dispose()
    this.renderer = undefined
    this.canvas.remove()
  }
}

export const canvaskit_renderer = new CanvasKitRenderer()
