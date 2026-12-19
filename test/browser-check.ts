import { create_gpu_renderer, render_gpu } from '@gum-jsx/gpu'
import type { GpuRenderer } from '@gum-jsx/gpu'
import { Fonts, LayoutPass, Points, Text, make_fragment, px } from '@gum-jsx/core'
import { glyph_run } from '@gum-jsx/core/output'
import type { Fragment } from '@gum-jsx/core'
import wasm_url from 'canvaskit-wasm/bin/canvaskit.wasm' with { type: 'file' }

// Read actual WebGL pixels immediately after drawing, before buffer presentation.
function pixel(canvas: HTMLCanvasElement, x: number, y: number): string {
  const gl = canvas.getContext('webgl2')!, rgba = new Uint8Array(4)
  gl.readPixels(x, canvas.height - 1 - y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, rgba)
  return [...rgba].join(',')
}
function check(condition: boolean, message: string): void {
  if (!condition) throw new Error(message)
}
function throws(action: () => void): boolean {
  try { action(); return false } catch { return true }
}

// Exercise the public resource lifecycle on two independent GPU canvases.
async function run() {
  const first = document.querySelector<HTMLCanvasElement>('#first')!
  const second = document.querySelector<HTMLCanvasElement>('#second')!
  const renderers: GpuRenderer[] = []
  const fragment: Fragment = make_fragment({
    size: { width: 20, height: 12 }, children: [],
    draw: [{ kind: 'rect', rect: { x: 2, y: 2, width: 10, height: 6 },
      fill: '#ff0000', stroke: 'none', stroke_width: 0 }],
  })
  try {
    const renderer = await render_gpu(fragment, { canvas: first, wasm_url, ratio: 2 })
    renderers.push(renderer)
    check(first.width === 40 && first.height === 24, 'Backing resolution')
    check(first.style.width === '20px' && first.style.height === '12px', 'Logical canvas size')
    check(pixel(first, 8, 8) === '255,0,0,255', 'One-call render pixels')
    check(pixel(first, 0, 0) === '0,0,0,0', 'Transparent background')

    const other = await create_gpu_renderer(second, { wasm_url, ratio: 1, background: '#0000ff' })
    renderers.push(other)
    const frame = renderer.prepare(fragment)
    other.render(fragment)
    check(pixel(second, 0, 0) === '0,0,255,255', 'Background color')
    renderer.resize({ width: 40, height: 30 }, 1)
    frame.draw()
    check(Number(first.width) === 20 && Number(first.height) === 12, 'Retained frame after resize')
    check(pixel(first, 4, 4) === '255,0,0,255', 'Switching GPU contexts')
    other.render(fragment)
    check(pixel(second, 4, 4) === '255,0,0,255', 'Second context remains usable')

    // Sample the left stem of a live Plex H and its outward halo separately.
    const fonts = new Fonts()
    await fonts.load('IBM Plex Sans')
    const pass = new LayoutPass({ fonts: { value: fonts, version: fonts.version },
      text_mode: { value: 'live', version: 'live' } })
    const label = pass.layout(new Text({ children: 'H', font_size: px(64),
      color: '#ffffff', halo_color: '#ff0000', halo_width: px(3) }))
    const fill = label.children[0].fragment.draw[0]
    check(fill.kind === 'text' && glyph_run(label.draw[0])?.text === fill, 'Shared halo glyphs')
    const lettering = other.prepare(label)
    check(lettering.skipped_text_runs === 0, 'Live font available')
    other.render(fragment) // Release the cached font before replaying the picture.
    lettering.draw()
    check(pixel(second, 8, 28) === '255,255,255,255', 'Live glyph fill')
    check(pixel(second, 4, 28) === '255,0,0,255', 'Live glyph halo')
    check(pixel(second, 1, 28) === '0,0,255,255', 'Outside halo')
    lettering.dispose()

    // Only the visible picture is interactive, including after releasing a
    // temporary frame. Use client coordinates with a scaled canvas.
    let hits = ''
    const points = new LayoutPass().layout(new Points({
      width: px(20), height: px(12), points: [[0.2, 0.5], null, [0.8, 0.5]],
      point_size: px(4), click: hit => { hits += hit.index },
    }))
    const marks = renderer.prepare(points)
    first.style.transformOrigin = 'top left'
    first.style.transform = 'scale(2)'
    function click() {
      const rect = first.getBoundingClientRect()
      first.dispatchEvent(new MouseEvent('click', { clientX: rect.left + 32, clientY: rect.top + 12 }))
    }
    click()
    check(hits === '', 'Preparing a frame leaves current targets alone')
    marks.draw()
    click()
    frame.draw()
    click()
    renderer.render(points)
    click()
    check(hits === '22', 'Click uses the displayed frame and original point index')

    const duplicate = await create_gpu_renderer(first, { wasm_url }).then(() => false, () => true)
    check(duplicate, 'Concurrent canvas ownership')
    check(throws(() => renderer.resize(fragment.size, 0)), 'Invalid ratio rejected')
    frame.dispose()
    frame.dispose()
    check(throws(() => frame.draw()), 'Disposed picture rejected')
    const retained = renderer.prepare(fragment)
    renderer.dispose()
    click()
    check(hits === '22', 'Disposal removes canvas listeners')
    renderer.dispose()
    retained.dispose()
    check(throws(() => retained.draw()), 'Renderer disposes retained pictures')
    check(first.isConnected, 'Canvas remains in the DOM')

    const reused = await render_gpu(fragment, { canvas: first, wasm_url, ratio: 1 })
    renderers.push(reused)
    check(pixel(first, 4, 4) === '255,0,0,255', 'Canvas can be reused after disposal')
    return `PASS — public rendering, pixels, ratio, background, resizing, multiple canvases, and disposal\n${reused.info.renderer}`
  } finally {
    for (const renderer of renderers) renderer.dispose()
  }
}

const output = document.getElementById('result')!
run().then(message => { output.textContent = message }, error => {
  output.textContent = `FAIL — ${error instanceof Error ? error.stack : error}`
  console.error(error)
})
