import { LayoutPass, Points, layout_element, px } from '@gum-jsx/core'
import type { Fragment } from '@gum-jsx/core'
import { GeoMap, prepare_geo_source, world_countries } from '@gum-jsx/maps'

export type SceneOptions = {
  count: number
  seed: number
  distribution: 'clusters' | 'uniform'
  projection: 'naturalEarth1' | 'mercator' | 'orthographic'
  width: number
  height: number
  point_size: number
}
type GeoPoint = { lon: number; lat: number }
export type Scene = ReturnType<typeof build_scene>

export const defaults: SceneOptions = {
  count: 10_000, seed: 42, distribution: 'clusters', projection: 'naturalEarth1',
  width: 1200, height: 640, point_size: 2.5,
}

// Geography is prepared once, outside measured scene construction and layout.
const geography = prepare_geo_source(world_countries())
const centers = [
  [-122, 38], [-100, 40], [-74, 41], [-99, 20], [-74, 5], [-46, -23],
  [-70, -33], [-1, 52], [12, 49], [30, 51], [31, 30], [8, 9],
  [28, -26], [37, -1], [44, 33], [73, 22], [90, 24], [106, 12],
  [117, 35], [139, 36], [127, 37], [106, -6], [151, -33], [145, -38],
]

// A local PRNG keeps datasets repeatable and independent of global random state.
function random_source(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return (state + 0.5) / 4294967296
  }
}

// Clusters are synthetic, with no land mask; uniform points cover the sphere.
export function make_points(options: SceneOptions): GeoPoint[] {
  const random = random_source(options.seed)
  return Array.from({ length: options.count }, () => {
    if (options.distribution === 'uniform') {
      return { lon: random() * 360 - 180, lat: Math.asin(random() * 2 - 1) * 180 / Math.PI }
    }
    const [lon, lat] = centers[Math.floor(random() * centers.length)]
    const radius = Math.sqrt(-2 * Math.log(random()))
    const angle = random() * 2 * Math.PI
    return {
      lon: ((lon + radius * Math.cos(angle) * 6 + 540) % 360) - 180,
      lat: Math.max(-85, Math.min(85, lat + radius * Math.sin(angle) * 3)),
    }
  })
}

// Count occurrences, including repeated placements of a shared marker fragment.
function count_scene(fragment: Fragment) {
  const counts = { fragments: 0, paths: 0, commands: 0, points: 0 }
  function visit(node: Fragment) {
    counts.fragments++
    for (const draw of node.draw) {
      if (draw.kind === 'ellipse') counts.points++
      if (draw.kind === 'path') { counts.paths++; counts.commands += draw.commands.length }
    }
    for (const child of node.children) visit(child.fragment)
  }
  visit(fragment)
  return counts
}

// Build ordinary Gum elements, then expose their fragment to any output backend.
export function build_scene(options: SceneOptions) {
  const start = performance.now()
  const points = make_points(options)
  const generated = performance.now()
  const element = new GeoMap({
    source_resource: 'geography',
    width: px(options.width), height: px(options.height), padding: px(20),
    projection: options.projection, fit_to: 'sphere',
    ...(options.projection === 'orthographic' ? { rotate: [-15, -20] as const } : {}),
    fill: '#263e43', background: '#101f26', border_color: '#476067', border_width: px(0.55),
    children: new Points({
      points, point_size: px(options.point_size), fill: '#ffbe70', stroke: 'none', opacity: 0.75,
    }),
  })
  const constructed = performance.now()
  const pass = new LayoutPass({ geography: { value: geography, version: 1 } })
  const { fragment } = layout_element(element, { pass })
  const laid_out = performance.now()
  return {
    fragment, options: { ...options }, counts: count_scene(fragment),
    setup: {
      data_ms: generated - start,
      construction_ms: constructed - generated,
      layout_ms: laid_out - constructed,
    },
  }
}
