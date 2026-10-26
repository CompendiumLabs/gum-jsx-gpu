import { render_svg } from '@gum-jsx/core'
import { build_scene, defaults } from './scene'
import type { Scene, SceneOptions } from './scene'
import { measure_render, next_frame, summarize } from './benchmark'
import type { Sample } from './benchmark'
import type { PreparedRender, Renderer } from './renderer'
import { svg_renderer } from './svg'
import { canvaskit_renderer } from './canvaskit'

declare const __BENCH_BUILD__: string | undefined
const build_mode = typeof __BENCH_BUILD__ === 'undefined' ? 'development' : __BENCH_BUILD__
const form = document.querySelector<HTMLFormElement>('#controls')!
const settings = document.querySelector<HTMLFieldSetElement>('#settings')!
const surface = document.querySelector<HTMLElement>('#surface')!
const status = document.querySelector<HTMLElement>('#status')!
const selector = document.querySelector<HTMLSelectElement>('[name="renderer"]')!
const benchmark = document.querySelector<HTMLButtonElement>('#benchmark')!
const compare = document.querySelector<HTMLButtonElement>('#compare')!
const export_json = document.querySelector<HTMLButtonElement>('#export-json')!
const export_svg = document.querySelector<HTMLButtonElement>('#export-svg')!
const renderers: Record<string, Renderer> = { svg: svg_renderer, canvaskit: canvaskit_renderer }
const reports = new Map<string, ReturnType<typeof make_report>>()
let scene: Scene | undefined
let prepared: PreparedRender | undefined

// Keep presentation and report construction outside measured backend work.
function show(id: string, value: string) { document.getElementById(id)!.textContent = value }
function milliseconds(value: number) { return `${value.toFixed(1)} ms` }
function number(value: number) { return value.toLocaleString('en-US') }
function selected_renderer() { return renderers[selector.value] }

function read_options(): SceneOptions {
  const values = new FormData(form)
  const [width, height] = String(values.get('viewport')).split(',').map(Number)
  return {
    ...defaults, width, height,
    count: Number(values.get('count')), seed: Number(values.get('seed')),
    point_size: Number(values.get('point_size')),
    distribution: values.get('distribution') as SceneOptions['distribution'],
    projection: values.get('projection') as SceneOptions['projection'],
  }
}

// Include raw measurements and environmental context for saved comparisons.
function make_report(current: Scene, renderer: Renderer, samples: Sample[], warmups: number) {
  const rect = surface.getBoundingClientRect()
  const viewport = document.querySelector<HTMLElement>('#viewport')!
  return {
    version: 2, timestamp: new Date().toISOString(), renderer: renderer.id,
    mode: 'fresh-render', build: build_mode, backend: renderer.details?.(),
    options: current.options, counts: current.counts, setup: current.setup,
    warmups, samples, summary: summarize(samples),
    environment: {
      user_agent: navigator.userAgent, device_pixel_ratio: devicePixelRatio,
      hardware_concurrency: navigator.hardwareConcurrency,
      surface: { width: rect.width, height: rect.height },
      viewport: {
        width: viewport.clientWidth, height: viewport.clientHeight,
        scroll_left: viewport.scrollLeft, scroll_top: viewport.scrollTop,
      },
      window: { width: innerWidth, height: innerHeight },
    },
  }
}

// A comparison is available only for two completed benchmark runs of this scene.
function show_comparison() {
  const svg = reports.get('svg'), gpu = reports.get('canvaskit')
  const section = document.getElementById('comparison')!
  section.hidden = !svg?.warmups || !gpu?.warmups
  if (section.hidden || !svg || !gpu) return
  const rows = document.getElementById('comparison-rows')!
  rows.replaceChildren()
  for (const report of [svg, gpu]) {
    const row = document.createElement('tr')
    const values = [renderers[report.renderer].label,
      ...(['prepare_ms', 'mount_ms', 'submit_ms', 'frame_ms'] as const)
        .map(key => milliseconds(report.summary[key].median))]
    for (const value of values) {
      const cell = document.createElement('td')
      cell.textContent = value
      row.append(cell)
    }
    rows.append(row)
  }
  const cpu = svg.summary.submit_ms.median / gpu.summary.submit_ms.median
  const frame = svg.summary.frame_ms.median / gpu.summary.frame_ms.median
  show('speedup', `SVG / CanvasKit: ${cpu.toFixed(2)}× CPU · ${frame.toFixed(2)}× frame elapsed`)
}

// Preserve the last benchmark while switching between its visual outputs.
function show_results(renderer: Renderer) {
  const report = reports.get(renderer.id)
  if (!report) return
  const { setup, counts, summary, samples, backend } = report
  show('setup-ms', milliseconds(setup.data_ms + setup.construction_ms))
  show('layout-ms', milliseconds(setup.layout_ms))
  show('prepare-label', renderer.preparation)
  show('mount-label', renderer.mounting)
  for (const key of ['prepare', 'mount', 'frame'] as const) {
    show(`${key}-ms`, milliseconds(summary[`${key}_ms`].median))
  }
  for (const key of ['prepare', 'mount'] as const) {
    show(`${key}-tail`, samples.length === 1 ? 'single sample'
      : `p95 ${milliseconds(summary[`${key}_ms`].p95)}`)
  }
  show('scene-stats', `${renderer.label} · ${number(counts.points)} projected points · `
    + `${number(counts.paths)} paths · ${number(counts.commands)} path commands · `
    + `${number(counts.fragments)} fragment occurrences`)
  show('engine-stats', renderer.id === 'canvaskit'
    ? `CanvasKit ${backend?.version} · setup ${milliseconds(Number(backend?.renderer_init_ms))} · `
      + `surface ${milliseconds(Number(backend?.surface_init_ms))} (excluded) · ${backend?.renderer}`
      + (backend?.skipped_text_runs ? ` · ${backend.skipped_text_runs} live text runs skipped` : '')
    : 'Native SVG · three decimal places · browser painting follows DOM submission')
  export_json.disabled = false
  show_comparison()
}

// Disable edits during a run; scene settings apply only on Build scene.
async function run(action: () => Promise<void>) {
  settings.disabled = true
  status.classList.remove('error')
  try { await action() }
  catch (error) {
    status.textContent = error instanceof Error ? error.message : String(error)
    status.classList.add('error')
    console.error(error)
  } finally { settings.disabled = false }
}

async function initialize(renderer: Renderer, current: Scene) {
  status.textContent = `Preparing ${renderer.label}…`
  await next_frame()
  await renderer.initialize?.(current.fragment)
}

// A preview may reuse saved results, but always redraws the selected backend.
async function preview(renderer: Renderer, current: Scene) {
  await initialize(renderer, current)
  const result = await measure_render(renderer, current.fragment, surface, prepared)
  prepared = result.prepared
  if (!reports.has(renderer.id)) reports.set(renderer.id, make_report(current, renderer, [result.sample], 0))
  show_results(renderer)
  const measured = reports.get(renderer.id)!.warmups
  status.textContent = `${renderer.label} ready · ${measured ? 'saved benchmark' : 'initial render'}`
}

async function rebuild(options: SceneOptions) {
  status.textContent = 'Building scene…'
  await next_frame()
  const current = build_scene(options)
  prepared?.dispose()
  prepared = undefined
  reports.clear()
  show_comparison()
  export_json.disabled = true
  scene = current
  surface.style.width = `${options.width}px`
  surface.style.height = `${options.height}px`
  show('scene-label', `WORLD / ${number(options.count)} POINTS`)
  show('scene-size', `${options.width} × ${options.height}`)
  benchmark.disabled = false
  compare.disabled = false
  export_svg.disabled = false
  await preview(selected_renderer(), current)
}

// Reverse backend order on alternate rounds to reduce systematic ordering bias.
async function run_benchmark(count: number, backends: Renderer[]) {
  if (!scene) return
  const current = scene
  const samples = new Map(backends.map(renderer => [renderer.id, [] as Sample[]]))
  for (const renderer of backends) {
    await initialize(renderer, current)
    reports.delete(renderer.id)
  }
  export_json.disabled = true
  show_comparison()
  for (let index = 0; index < count + 2; index++) {
    const order = index % 2 ? [...backends].reverse() : backends
    for (const renderer of order) {
      status.textContent = `${renderer.label} · ` + (index < 2 ? `warmup ${index + 1} / 2…`
        : `sample ${index - 1} / ${count}…`)
      const result = await measure_render(renderer, current.fragment, surface, prepared)
      prepared = result.prepared
      if (index >= 2) samples.get(renderer.id)!.push(result.sample)
    }
  }
  for (const renderer of backends) {
    reports.set(renderer.id, make_report(current, renderer, samples.get(renderer.id)!, 2))
  }
  await preview(selected_renderer(), current)
  status.textContent = `${count} samples per renderer · median values · 2 warmups excluded`
}

// Downloads are outside measurements and contain the last built scene's results.
function download(name: string, contents: string, type: string) {
  const url = URL.createObjectURL(new Blob([contents], { type }))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

form.addEventListener('submit', event => {
  event.preventDefault()
  const options = read_options()
  void run(() => rebuild(options))
})
selector.addEventListener('change', () => {
  if (scene) void run(() => preview(selected_renderer(), scene!))
})
for (const [button, both] of [[benchmark, false], [compare, true]] as const) {
  button.addEventListener('click', () => {
    if (!form.reportValidity()) return
    const count = Number(new FormData(form).get('samples'))
    const backends = both ? [svg_renderer, canvaskit_renderer] : [selected_renderer()]
    void run(() => run_benchmark(count, backends))
  })
}
export_json.addEventListener('click', () => {
  if (scene && reports.size) download(`gum-rendering-${scene.options.count}-${scene.options.seed}.json`,
    JSON.stringify({ version: 2, reports: [...reports.values()] }, null, 2), 'application/json')
})
export_svg.addEventListener('click', () => {
  if (scene) download(`gum-map-${scene.options.count}.svg`,
    render_svg(scene.fragment, { precision: 3 }), 'image/svg+xml')
})
window.addEventListener('pagehide', event => {
  if (event.persisted) return
  prepared?.dispose()
  for (const renderer of Object.values(renderers)) renderer.dispose?.()
})

show('build-mode', build_mode)
void run(() => rebuild(defaults))
