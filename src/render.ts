import CanvasKitInit from 'canvaskit-wasm'
import type { CanvasKit, GrDirectContext, Surface, WebGLContextHandle } from 'canvaskit-wasm'
import { create_picker, type Fragment, type Picker } from '@gum-jsx/core'
import { record_fragment, type FontCache } from './canvaskit-drawing'

type Size = Readonly<{ width: number; height: number }>
type GpuOptions = Readonly<{
  /** URL of canvaskit-wasm 0.42.0's bin/canvaskit.wasm, served by the application. */
  wasm_url: string
  /** Backing pixels per fragment unit; defaults to the current devicePixelRatio. */
  ratio?: number
  /** Solid CSS color behind each frame; transparent by default. */
  background?: string
}>
type FragmentGpuOptions = GpuOptions & Readonly<{ canvas: HTMLCanvasElement }>
type GpuInfo = Readonly<{
  version: string
  backend: 'WebGL2'
  renderer: string
  backing_width: number
  backing_height: number
  ratio: number
  skipped_text_runs: number
}>
interface GpuFrame {
  readonly size: Size
  readonly skipped_text_runs: number
  /** Clear and replay this picture; resize the owner's surface if needed. */
  draw(): void
  /** Release this picture. Safe to call more than once. */
  dispose(): void
}
interface GpuRenderer {
  readonly canvas: HTMLCanvasElement
  readonly info: GpuInfo
  /** Preallocate a surface in fragment units; an explicit ratio persists. */
  resize(size: Size, ratio?: number): void
  /** Record a reusable picture without drawing or allocating the surface. */
  prepare(fragment: Fragment): GpuFrame
  /** Record, draw, and release a temporary picture, reusing the GPU context. */
  render(fragment: Fragment): void
  /** Release all pictures, the surface, and context; leave the canvas in the DOM. */
  dispose(): void
}

const engines = new Map<string, Promise<CanvasKit>>()
const owners = new WeakSet<HTMLCanvasElement>()

// Share Wasm initialization across canvases, allowing failed loads to be retried.
function load_engine(url: string): Promise<CanvasKit> {
  let engine = engines.get(url)
  if (!engine) {
    engine = CanvasKitInit({ locateFile: () => url }).catch(error => {
      engines.delete(url)
      throw error
    })
    engines.set(url, engine)
  }
  return engine
}

// Reject invalid dimensions before changing the caller's canvas or GPU resources.
function positive(value: number, name: string): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be positive and finite`)
  }
  return value
}

// Own one WebGL context and surface, with pictures that survive surface resizing.
class CanvasRenderer implements GpuRenderer {
  private surface?: Surface
  private frames = new Set<GpuFrame>()
  private fonts: FontCache = new Map()
  private disposed = false
  private ratio?: number
  private limit: number
  private background: Float32Array
  private metadata: GpuInfo
  private picker?: Picker
  private size?: Size

  constructor(readonly canvas: HTMLCanvasElement, private kit: CanvasKit,
    private handle: WebGLContextHandle, private context: GrDirectContext,
    private gl: WebGL2RenderingContext, options: GpuOptions) {
    this.ratio = options.ratio
    const viewport = gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array
    this.limit = Math.min(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE),
      gl.getParameter(gl.MAX_TEXTURE_SIZE), viewport[0], viewport[1])
    this.background = options.background === undefined
      ? kit.TRANSPARENT : kit.parseColorString(options.background)
    const debug = gl.getExtension('WEBGL_debug_renderer_info')
    this.metadata = {
      version: '0.42.0', backend: 'WebGL2', backing_width: 0, backing_height: 0,
      ratio: options.ratio ?? globalThis.devicePixelRatio ?? 1, skipped_text_runs: 0,
      renderer: gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER),
    }
  }

  get info(): GpuInfo { return { ...this.metadata } }

  // Use logical page pixels even on high-DPI or CSS-scaled canvases.
  private pointer = (event: MouseEvent) => {
    if (!this.picker || !this.size || event.defaultPrevented || this.gl.isContextLost()) return
    const { left, top, width, height } = this.canvas.getBoundingClientRect()
    if (!width || !height) return
    const point = { x: (event.clientX - left) * this.size.width / width,
      y: (event.clientY - top) * this.size.height / height }
    if (event.type === 'click') this.picker.click(point)
    else this.picker.move(point)
  }

  private leave = () => { this.picker?.move(null) }

  // Prepared pictures can be drawn out of order. Follow the last submitted
  // frame even when render() immediately releases its temporary picture.
  private bind(fragment: Fragment) {
    if (this.picker) this.picker.update(fragment)
    else {
      const picker = create_picker(fragment)
      if (!picker.interactive) return
      this.picker = picker
      this.canvas.addEventListener('click', this.pointer)
      this.canvas.addEventListener('pointermove', this.pointer)
      this.canvas.addEventListener('pointerleave', this.leave)
      this.canvas.addEventListener('pointercancel', this.leave)
    }
    this.size = fragment.size
    if (!this.picker.interactive) this.unbind()
  }

  private unbind() {
    if (!this.picker) return
    this.canvas.removeEventListener('click', this.pointer)
    this.canvas.removeEventListener('pointermove', this.pointer)
    this.canvas.removeEventListener('pointerleave', this.leave)
    this.canvas.removeEventListener('pointercancel', this.leave)
    this.picker = undefined
    this.size = undefined
  }

  // Context loss is explicit; callers recreate the renderer after recovery.
  private check() {
    if (this.disposed) throw new Error('GPU renderer has been disposed')
    if (this.gl.isContextLost()) throw new Error('WebGL context lost; recreate the GPU renderer')
  }

  resize(size: Size, ratio?: number): void {
    this.check()
    const scale = positive(ratio ?? this.ratio ?? globalThis.devicePixelRatio ?? 1, 'ratio')
    const width = Math.ceil(positive(size.width, 'width') * scale)
    const height = Math.ceil(positive(size.height, 'height') * scale)
    const limit = this.limit
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height)
      || width < 1 || height < 1 || width > limit || height > limit) {
      throw new RangeError(`GPU backing dimensions must not exceed ${limit} pixels per side`)
    }

    // Allocate only when backing dimensions change, keeping logical CSS size exact.
    if (!this.surface || this.canvas.width !== width || this.canvas.height !== height) {
      this.surface?.delete()
      this.surface = undefined
      this.canvas.width = width
      this.canvas.height = height
      this.surface = this.kit.MakeOnScreenGLSurface(
        this.context, width, height, this.kit.ColorSpace.SRGB) ?? undefined
      if (!this.surface) throw new Error('CanvasKit could not allocate a GPU surface at this size')
    }
    if (ratio !== undefined) this.ratio = ratio
    this.canvas.style.width = `${size.width}px`
    this.canvas.style.height = `${size.height}px`
    this.metadata = { ...this.metadata, backing_width: width, backing_height: height, ratio: scale }
  }

  // A frame uses the current surface, so old pictures remain valid after resizing.
  prepare(fragment: Fragment): GpuFrame {
    this.check()
    const size = { width: positive(fragment.size.width, 'width'),
      height: positive(fragment.size.height, 'height') }
    const { picture, skipped_text } = record_fragment(this.kit, fragment, this.fonts)
    this.metadata = { ...this.metadata, skipped_text_runs: skipped_text }
    let disposed = false
    const frame: GpuFrame = {
      size, skipped_text_runs: skipped_text,
      draw: () => {
        this.check()
        if (disposed) throw new Error('GPU frame has been disposed')
        this.resize(size)
        const surface = this.surface!, canvas = surface.getCanvas()
        canvas.clear(this.background)
        canvas.save()
        try {
          canvas.scale(this.metadata.ratio, this.metadata.ratio)
          canvas.drawPicture(picture)
        } finally { canvas.restore() }
        surface.flush()
        this.bind(fragment)
        this.metadata = { ...this.metadata, skipped_text_runs: skipped_text }
      },
      dispose: () => {
        if (disposed) return
        disposed = true
        picture.delete()
        this.frames.delete(frame)
      },
    }
    this.frames.add(frame)
    return frame
  }

  // Ordinary rendering never retains a picture after submitting its commands.
  render(fragment: Fragment): void {
    const frame = this.prepare(fragment)
    try { frame.draw() } finally { frame.dispose() }
  }

  // The caller owns the DOM node; disposal only releases our native resources.
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.unbind()
    for (const frame of this.frames) frame.dispose()
    for (const font of this.fonts.values()) font.delete()
    this.fonts.clear()
    this.surface?.delete()
    this.surface = undefined
    this.context.releaseResourcesAndAbandonContext()
    this.context.delete()
    this.kit.deleteContext(this.handle)
    owners.delete(this.canvas)
  }
}

/** Initialize a reusable browser renderer. One live renderer may own each canvas. */
async function create_gpu_renderer(canvas: HTMLCanvasElement, options: GpuOptions): Promise<GpuRenderer> {
  if (!options.wasm_url) throw new TypeError('GPU rendering requires a CanvasKit wasm_url')
  if (options.ratio !== undefined) positive(options.ratio, 'ratio')
  if (owners.has(canvas)) throw new Error('This canvas already has a GPU renderer')
  owners.add(canvas)
  let kit: CanvasKit | undefined, handle: WebGLContextHandle | undefined
  let context: GrDirectContext | null = null
  try {
    kit = await load_engine(options.wasm_url)
    handle = kit.GetWebGLContext(canvas, {
      majorVersion: 2, alpha: 1, antialias: 0, stencil: 1, preserveDrawingBuffer: 0,
    })
    if (handle <= 0) throw new Error('CanvasKit needs WebGL2; no software fallback is used')
    context = kit.MakeWebGLContext(handle)
    if (!context) throw new Error('CanvasKit could not create a GPU context')
    const gl = canvas.getContext('webgl2')!
    if (gl.isContextLost()) throw new Error('WebGL context lost; use a fresh canvas')
    return new CanvasRenderer(canvas, kit, handle, context, gl, options)
  } catch (error) {
    context?.releaseResourcesAndAbandonContext()
    context?.delete()
    if (handle !== undefined && handle > 0) kit?.deleteContext(handle)
    owners.delete(canvas)
    throw error
  }
}

/** Draw a completed Gum fragment to a canvas; dispose the returned renderer when done. */
async function render_gpu(fragment: Fragment, options: FragmentGpuOptions): Promise<GpuRenderer> {
  const renderer = await create_gpu_renderer(options.canvas, options)
  try {
    renderer.render(fragment)
    return renderer
  } catch (error) {
    renderer.dispose()
    throw error
  }
}

export { create_gpu_renderer, render_gpu }
export type { GpuRenderer, GpuFrame, GpuInfo, GpuOptions, FragmentGpuOptions }
