# Gum rendering lab example

An example consuming the public `@gum-jsx/gpu` API, with a browser testbed for rendering a world map and many points with Gum.
Two backends consume the same laid-out scene: native inline SVG and
CanvasKit 0.42.0 over WebGL2. There is no React, map interaction, or external map
service. CanvasKit is the default preview; select SVG to check the reference.

## Run

From the Bun workspace root:

```sh
bun install
bun run --cwd gum-jsx-gpu start
```

Open http://localhost:3032. `PORT=3033 bun run --cwd gum-jsx-gpu start` chooses
another port. The default server builds production assets once, with runtime
freezing and HMR disabled. Restart it after edits. `bun run --cwd gum-jsx-gpu dev`
enables hot reload for development; don't compare its timings to production.

Inside this package, `bun run build` writes a static site to `dist/`,
`bun run typecheck` checks TypeScript, and `bun run test` checks the package entry point and production
browser builds. Dependencies use the workspace's existing core and maps packages.
CanvasKit's pinned JavaScript and Wasm are bundled and served locally, including
in the static build; no CDN is required.

## Scene

The default is 10,000 synthetic points on a 1200 × 640 Natural Earth map.
Controls select point count (including zero), distribution, projection, size,
and seed. Press **Build scene** to apply them. **Run benchmark** always uses the
last built scene. Increasing the point count preserves the smaller dataset as a
prefix for a fixed seed and distribution. Switching renderer reuses that scene
without another layout pass. **Compare both** runs both backends, reversing order
on alternate rounds, and shows their median timings and SVG/CanvasKit ratios.

City clusters are approximate and are not restricted to land. Uniform samples
cover equal areas of the sphere. Orthographic clipping omits hidden points;
the displayed count reports generated marker drawings, not source points or
pixel visibility. Mercator can place points outside the viewport clip.

The atlas is bundled by `@gum-jsx/maps` (world-atlas 2.0.2 / Natural Earth 110m).
It is prepared once at module initialization. No network requests or fonts are
needed after loading the application assets. The scene uses ordinary `GeoMap`
and `Points`, retaining Gum's normal projection, clipping, and fragment structure.

## Measurements

| Value | Work included |
| --- | --- |
| Data + construction | Deterministic point generation and fresh Gum element construction. |
| Layout | A fresh layout pass, geographic projection, and fragment creation. Atlas preparation is excluded. |
| Renderer preparation | Fresh SVG serialization (three decimal places) or fresh Skia picture recording from the same fragment. |
| Mount / submit | Parse and insert SVG, or play the Skia picture onto the GPU surface and flush. Also forces browser layout. |
| Combined CPU | Preparation + mount, using the median of their per-sample sums. Does not wait for GPU completion. |
| Frame elapsed | Preparation + mount + waiting through two animation-frame callbacks. Includes frame scheduling and a paint opportunity. |

The initial render reports one sample. A benchmark performs two unreported
warmups, then the requested number of fresh renders of the **same fragment**.
Renderer preparation, mount, and frame elapsed show medians; preparation and
mount also show p95. The original data/construction/layout values remain fixed.
Previous-output teardown happens before the frame starts, so switching from SVG
does not charge SVG DOM destruction to CanvasKit. Raw samples include `cleanup_ms`
separately; the comparison excludes it. Export results saves both backends' raw
samples, setup timings, settings, scene counts, build mode, browser, pixel ratio,
driver information, and surface/viewport dimensions.

CanvasKit engine/context setup and surface allocation happen **outside** the measured
samples and are reported separately. Its WebGL context and surface persist across
samples; each sample records a fresh picture and deletes the previous picture.
Path/paint caches exist only within one recording. No cached picture is substituted
for fresh preparation. Canvas backing pixels follow `devicePixelRatio`, while
logical geometry and CSS dimensions match SVG. Surface allocation repeats on size
or device-pixel-ratio changes. Both backends get two warmups per benchmark run.

Frame elapsed is **not GPU time, isolated paint time, or sustained FPS**.
Keep the tab visible; hiding it aborts a run. Use the same viewport and device
pixel ratio across comparisons. The scene stays at its actual CSS pixel size in
a scrolling viewport, so a narrower window can clip the visible area and change
painting cost. Keep browser zoom and scroll position consistent, avoid concurrent
benchmarks, and repeat runs to check noise. DevTools can independently identify
paint and rasterization costs. This baseline replaces the entire SVG; it is not
an estimate of `gum-jsx-react`'s retained DOM performance. These ratios describe
this workload and browser, not a universal GPU speedup. A GPU `flush()` submits
work asynchronously. Frame elapsed also depends on refresh rate and compositor
scheduling, so it is not a throughput estimate.

## CanvasKit scope

The renderer records paths (including quadratic/cubic curves), rectangles,
ellipses, fills, strokes/dashes/caps/joins, PNG images, placements, affine transforms,
and intersecting rectangular/rounded/path clips. Shared marker drawings reuse
their prepared paint within a recording. Geometry stays at full floating-point
precision until CanvasKit's float conversion. Antialiasing can differ from SVG.
Fill and stroke alpha are applied separately; their overlap can differ from SVG's
element opacity semantics. The map scene uses separate fill and stroke drawings.

**Live text is skipped** and counted in renderer metadata. Outlined text is already
paths and renders normally. The benchmark scene has no text. This is an experimental
rendering adapter, not a complete replacement for Gum's SVG backend.

GPU surfaces are created explicitly with `GetWebGLContext`, `MakeWebGLContext`,
and `MakeOnScreenGLSurface`; there is no CanvasKit software-surface fallback.
WebGL itself may use a software driver such as SwiftShader, so inspect the driver
shown below the measurements. WebGL2 creation failures are reported; SVG remains
available. Context loss requires recreating the renderer on a fresh canvas (or reloading the lab). Native pictures, paths, paints,
images, surfaces, and contexts are released explicitly rather than relying on GC.

## Code

- `scene.ts` owns the deterministic map and layout, returning a core `Fragment`.
- `renderer.ts` defines the lab's preparation/mounting measurement interface.
- `svg.ts` provides the SVG reference backend.
- `canvaskit.ts` adapts `create_gpu_renderer` from `@gum-jsx/gpu` to that interface.
- `benchmark.ts` measures fresh preparation and submission without rerunning layout.
- `app.ts` owns controls, reports, and exports.

The actual GPU implementation lives in `../../src/`. The example imports only
its public package entry point. Map data is a development dependency of the
example, not a runtime dependency of the GPU renderer.

This benchmark still measures fresh recording; retained-picture redraws should
be a separate mode. Keep initialization outside samples and report the actual
driver rather than silently substituting software rendering.
