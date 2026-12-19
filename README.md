# @gum-jsx/gpu

Render completed [Gum](https://github.com/CompendiumLabs/gum-jsx) fragments to a
browser canvas using CanvasKit 0.42.0 and WebGL2. Like the PNG and PDF backends,
this package accepts a core `Fragment` and publishes TypeScript source. It has no
React or map data dependency.

## Fragment rendering

```ts
import { LayoutPass, Rect, px } from '@gum-jsx/core'
import { render_gpu } from '@gum-jsx/gpu'

const fragment = new LayoutPass().layout(
  new Rect({ width: px(400), height: px(240), fill: '#263e43' }),
)
const canvas = document.querySelector<HTMLCanvasElement>('#background')!
const renderer = await render_gpu(fragment, {
  canvas,
  wasm_url: '/assets/canvaskit.wasm',
  ratio: 2,
})

// Reuse the context for another completed fragment; no new Wasm initialization.
renderer.render(fragment)

// When the layer is removed, release its native resources.
renderer.dispose()
```

`render_gpu(fragment, options)` loads CanvasKit, creates a renderer, draws once,
and returns a `Promise<GpuRenderer>`. Subsequent `renderer.render(fragment)` calls
are synchronous submissions; they do not wait for GPU completion. Each call
records and releases its own picture. The renderer owns the GPU context and
surface until `dispose()` is called.

| Option | Behavior |
| --- | --- |
| `canvas` | Required `HTMLCanvasElement`, dedicated to this renderer. |
| `wasm_url` | Required URL for `canvaskit-wasm@0.42.0/bin/canvaskit.wasm`. |
| `ratio` | Positive backing pixels per fragment unit; defaults to the current `devicePixelRatio`, or `1`. |
| `background` | Solid CSS color behind each frame; transparent by default. |

The canvas's CSS width and height match the fragment. Backing dimensions are
rounded up; geometry is scaled by the exact ratio. Dimensions must be positive,
finite, and within the WebGL implementation's limits. Surface allocation repeats
only when backing dimensions change. The caller owns the canvas and its CSS
pointer behavior. For a background layer, set `pointer-events: none`.

## Live text and halos

Load the faces before layout and choose `live` for ordinary text or `mixed`
to keep math outlined. The renderer uses the same font bytes and positioned
glyphs that Gum used for measurement. GPU drawing needs no browser font
registration or second download.

```ts
import { Fonts, LayoutPass, Text, px } from '@gum-jsx/core'

const fonts = new Fonts()
await fonts.load('IBM Plex Sans')
const pass = new LayoutPass({
  fonts: { value: fonts, version: fonts.version },
  text_mode: { value: 'live', version: 'live' },
})
const label = pass.layout(new Text({
  children: 'A Coruña', font_size: px(18), color: '#263e43',
  halo_color: '#fff6df', halo_width: px(1.5),
}))
renderer.render(label)
```

CanvasKit strokes the shaped glyphs underneath the whole paragraph before
filling the letters. `halo_width` measures the outward extent. The renderer
reuses faces across consecutive pictures and releases them on disposal.
Default path-mode text continues to render as ordinary paths.

Live glyphs require the in-memory fragment and a shared instance of
`@gum-jsx/core`. JSON omits the font readers. Color emoji and text without
positioned glyphs or a matching font source are counted in `skipped_text_runs`.
Use `mixed` for math, or `path` for portable outline geometry. A face that
CanvasKit cannot decode raises an error.

## Picking

The renderer dispatches Gum `click`, `enter`, `hover` and `leave` callbacks
on the canvas using logical fragment coordinates. The last drawn picture
determines the active targets. Preparing a frame leaves them unchanged, and
releasing a picture keeps the displayed drawing interactive. Drawing a scene
without callbacks or disposing the renderer removes the canvas listeners.

```ts
const marks = new Points({
  width: px(400), height: px(200), points, point_size: px(10),
  click: ({ index }) => select(points[index]),
})
renderer.render(new LayoutPass().layout(marks))
```

Import `Points`, `px` and `LayoutPass` from `@gum-jsx/core`. For a custom gesture
or an overlap menu, give elements a `hit_id` and call
`create_picker(fragment).hits(point, tolerance)` from the application.

## Wasm asset

Serve the pinned CanvasKit package's **standard** `bin/canvaskit.wasm` from your
application and pass its URL. The library has no CDN default or bundler-specific
asset import. Do not substitute a different CanvasKit version or its full build.

The included Bun example bundles the asset like this:

```ts
import wasm_url from 'canvaskit-wasm/bin/canvaskit.wasm' with { type: 'file' }
import { create_gpu_renderer } from '@gum-jsx/gpu'

const renderer = await create_gpu_renderer(canvas, { wasm_url })
```

Applications importing that asset directly should declare `canvaskit-wasm` at
version `0.42.0` in their own dependencies. Other bundlers can use their asset URL
loader or copy the file into a static assets directory. Serve it with the
`application/wasm` content type. CSP must allow loading that URL and WebAssembly
compilation. Engine initialization is shared for the same URL, including across
multiple canvases; a failed load can be retried.

Importing `@gum-jsx/gpu` does not access the DOM, load Wasm, or create a context.
Rendering itself requires a browser with WebGL2. There is no Node rasterizer,
OffscreenCanvas API, or CanvasKit software fallback. WebGL may still use a software
driver; `renderer.info.renderer` reports the actual driver.

## Repeated drawing and preparation

`create_gpu_renderer(canvas, options)` initializes the reusable renderer without
drawing. It accepts the same options as `render_gpu`, with `canvas` supplied as the
first argument. Use `render()` for ordinary updates, or explicitly retain a frame:

```ts
const renderer = await create_gpu_renderer(canvas, { wasm_url })
renderer.resize(fragment.size)          // Optional allocation before measurement
const frame = renderer.prepare(fragment) // Record once; no surface submission
frame.draw()                            // Clear, replay, and flush
frame.draw()                            // Replay without recording again
frame.dispose()                         // Release this picture
renderer.dispose()                      // Release remaining pictures and context
```

A prepared frame belongs to its renderer. `draw()` uses the current surface and
resizes it to the frame's logical size, so pictures remain usable after another
fragment changes the canvas size. `resize(size, ratio)` can change the persistent
sampling ratio. Each draw clears the entire surface; frames do not accumulate.

`renderer.info` reports the CanvasKit version, backend/driver, backing dimensions,
ratio, and last prepared/drawn frame's skipped live-text count. Each frame also
exposes `size` and `skipped_text_runs`. `dispose()` is idempotent; using a disposed
renderer or frame throws. Only one live renderer may own a canvas at a time.
After disposal the DOM canvas remains available for reuse. Context loss throws;
dispose the renderer and create another on a fresh canvas (or after browser context
restoration). Context recovery is not automatic.

## Drawing support

Paths with `M/L/Q/C/Z` commands, rectangles and rounded corners, ellipses,
fills, strokes/dashes/caps/joins, PNG images, placements, affine transforms, and
intersecting rectangular/rounded/path clips are supported. Debug overlays are
lowered through core's shared output preparation. Paths and paints are shared
within each recording. Native pictures, paths, paints, images, surfaces, and
contexts are released explicitly.

This is an experimental backend. Antialiasing can differ from SVG. Fill and stroke
alpha are applied separately, so their overlap can differ from SVG element
opacity. Fragment labels are not drawn. The application owns gestures and
keyboard navigation.

## Map example and development

The [rendering lab](examples/map/README.md) compares this public API with SVG using
a deterministic world map and many points. Its controls, scene generation, and
benchmark adapter live entirely under `examples/map/`.

From the workspace root:

```sh
bun install
bun run --cwd gum-jsx-gpu start        # Production example at http://localhost:3032
bun run --cwd gum-jsx-gpu dev          # Example with hot reload
bun run --cwd gum-jsx-gpu build        # Static example in dist/
bun run --cwd gum-jsx-gpu typecheck
bun run --cwd gum-jsx-gpu test         # Import and consumer bundle checks
bun run --cwd gum-jsx-gpu test:browser # Real WebGL API check at http://localhost:4194
```

The browser check verifies actual pixels, live glyphs and halos, background, retained pictures
across resizing, multiple contexts, and explicit resource disposal. The map lab
keeps initialization outside measured samples and records a fresh picture for each
sample; its frame elapsed measurement is not a GPU timer or sustained FPS.
