import type { CanvasKit, Canvas, Font, Paint, Path, SkPicture } from 'canvaskit-wasm'
import type { Drawing, Fragment, PathCommand, PixelRect, RectRadii, TextDraw } from '@gum-jsx/core'
import { glyph_run, prepare_render, type GlyphRun } from '@gum-jsx/core/output'

type Resource = { delete(): void }
type VectorDraw = Extract<Drawing, { kind: 'path' | 'rect' | 'ellipse' }>
export type FontCache = Map<GlyphRun['font_data'], Font>

// A run can be stroked and filled, placed repeatedly, or reused across frames.
// Keep the shaper's glyph IDs, kerning, ligatures, and y-down offsets intact.
type Glyphs = { ids: Uint16Array; positions: Float32Array }
const glyphs = new WeakMap<TextDraw, Glyphs>()
function positioned_glyphs(text: TextDraw): Glyphs {
  const cached = glyphs.get(text)
  if (cached) return cached
  const run = text.glyphs!
  const ids = new Uint16Array(run.length), positions = new Float32Array(run.length * 2)
  run.forEach(({ id, x, y }, i) => {
    ids[i] = id
    positions[2 * i] = x * text.font_size
    positions[2 * i + 1] = y * text.font_size
  })
  const result = { ids, positions }
  glyphs.set(text, result)
  return result
}

// Key by the exact source face, even when two providers use the same alias.
// SkFont retains the typeface and each recorded draw snapshots its settings.
function font_for(kit: CanvasKit, fonts: FontCache, run: GlyphRun): Font {
  let font = fonts.get(run.font_data)
  if (!font) {
    const face = kit.Typeface.MakeTypefaceFromData(run.font_data())
    if (!face) throw new Error(`CanvasKit could not decode ${run.text.font_family}`)
    try { font = new kit.Font(face) } finally { face.delete() }
    fonts.set(run.font_data, font)
    font.setSubpixel(true)
    font.setLinearMetrics(true)
    font.setHinting(kit.FontHinting.None)
    font.setEdging(kit.FontEdging.AntiAlias)
  }
  font.setSize(run.text.font_size)
  font.setSkewX(run.text.font_oblique ? -Math.tan(Math.PI / 15) : 0)
  return font
}

// Skia rects store edges; rounded rects append each corner's x/y radii.
function rect_array(rect: PixelRect): number[] {
  return [rect.x, rect.y, rect.x + rect.width, rect.y + rect.height]
}

function rounded_rect(rect: PixelRect, radius: RectRadii): number[] {
  const corners = 'x' in radius ? [radius, radius, radius, radius]
    : [radius.tl, radius.tr, radius.br, radius.bl]
  return [...rect_array(rect), ...corners.flatMap(corner => [corner.x, corner.y])]
}

// Record one picture, sharing paths and paints within this recording.
export function record_fragment(kit: CanvasKit, fragment: Fragment, fonts: FontCache): {
  picture: SkPicture; skipped_text: number
} {
  const resources: Resource[] = []
  const paths = new Map<readonly PathCommand[], Path>()
  const drawings = new Map<Drawing, (canvas: Canvas) => void>()
  const used_fonts = new Set<GlyphRun['font_data']>()
  let skipped_text = 0
  const own = <T extends Resource>(value: T): T => { resources.push(value); return value }

  // Transfer path commands in one call rather than crossing into Wasm per vertex.
  function path_for(commands: readonly PathCommand[]): Path {
    const cached = paths.get(commands)
    if (cached) return cached
    const values: number[] = []
    for (const command of commands) {
      switch (command.kind) {
        case 'M': values.push(kit.MOVE_VERB, command.x, command.y); break
        case 'L': values.push(kit.LINE_VERB, command.x, command.y); break
        case 'Q': values.push(kit.QUAD_VERB, command.x1, command.y1, command.x, command.y); break
        case 'C': values.push(kit.CUBIC_VERB, command.x1, command.y1,
          command.x2, command.y2, command.x, command.y); break
        case 'Z': values.push(kit.CLOSE_VERB); break
      }
    }
    const path = kit.Path.MakeFromCmds(values)
    if (!path) throw new Error('CanvasKit could not construct a Gum path')
    paths.set(commands, own(path))
    return path
  }

  // Apply alpha to the parsed color so rgba colors retain their own transparency.
  function make_paint(color: string, opacity = 1): Paint {
    const paint = own(new kit.Paint())
    const rgba = kit.parseColorString(color)
    rgba[3] *= opacity
    paint.setColor(rgba)
    paint.setAntiAlias(true)
    return paint
  }

  function vector_paints(draw: VectorDraw): Paint[] {
    const paints: Paint[] = []
    if (draw.fill !== 'none') paints.push(make_paint(draw.fill, draw.opacity))
    if (draw.stroke !== 'none' && draw.stroke_width > 0) {
      const paint = make_paint(draw.stroke, draw.opacity)
      paint.setStyle(kit.PaintStyle.Stroke)
      paint.setStrokeWidth(draw.stroke_width)
      paint.setStrokeMiter(draw.stroke_miterlimit ?? 4)
      const caps = { butt: kit.StrokeCap.Butt, round: kit.StrokeCap.Round, square: kit.StrokeCap.Square }
      const joins = { miter: kit.StrokeJoin.Miter, round: kit.StrokeJoin.Round, bevel: kit.StrokeJoin.Bevel }
      paint.setStrokeCap(caps[draw.stroke_linecap ?? 'butt'])
      paint.setStrokeJoin(joins[draw.stroke_linejoin ?? 'miter'])
      const dash = draw.stroke_dasharray
      if (dash?.some(value => value > 0)) {
        const intervals = dash.length % 2 ? [...dash, ...dash] : [...dash]
        paint.setPathEffect(own(kit.PathEffect.MakeDash(intervals)))
      }
      paints.push(paint)
    }
    return paints
  }

  // Prepare one callback per drawing identity, preserving shared marker geometry.
  function drawing_for(draw: Drawing): (canvas: Canvas) => void {
    const cached = drawings.get(draw)
    if (cached) return cached
    let render: (canvas: Canvas) => void
    const run = glyph_run(draw)
    if (run) {
      used_fonts.add(run.font_data)
      const { ids, positions } = positioned_glyphs(run.text)
      const { x, y } = run.origin
      const { fill, opacity } = run.text
      const paints = draw.kind === 'path' ? vector_paints(draw)
        : fill === 'none' ? [] : [make_paint(fill, opacity)]
      render = canvas => {
        const font = font_for(kit, fonts, run)
        for (const paint of paints) canvas.drawGlyphs(ids, positions, x, y, font, paint)
      }
    } else if (draw.kind === 'text') {
      // Color clusters and runs without a matching source cannot use glyph IDs.
      render = () => { skipped_text++ }
    } else if (draw.kind === 'image') {
      const bytes = Uint8Array.from(atob(draw.data.split(',')[1]), char => char.charCodeAt(0))
      const image = kit.MakeImageFromEncoded(bytes)
      if (!image) throw new Error('CanvasKit could not decode a Gum image')
      own(image)
      const paint = make_paint('#ffffff', draw.opacity)
      const source = [0, 0, image.width(), image.height()]
      const target = rect_array(draw.rect)
      render = canvas => canvas.drawImageRectOptions(image, source, target,
        kit.FilterMode.Linear, kit.MipmapMode.None, paint)
    } else {
      const paints = vector_paints(draw)
      if (draw.kind === 'path') {
        const path = path_for(draw.commands)
        render = canvas => { for (const paint of paints) canvas.drawPath(path, paint) }
      } else if (draw.kind === 'ellipse') {
        const { center, radius } = draw
        const oval = [center.x - radius.x, center.y - radius.y,
          center.x + radius.x, center.y + radius.y]
        render = canvas => { for (const paint of paints) canvas.drawOval(oval, paint) }
      } else if (draw.radius) {
        const rect = rounded_rect(draw.rect, draw.radius)
        render = canvas => { for (const paint of paints) canvas.drawRRect(rect, paint) }
      } else {
        const rect = rect_array(draw.rect)
        render = canvas => { for (const paint of paints) canvas.drawRect(rect, paint) }
      }
    }
    drawings.set(draw, render)
    return render
  }

  // Canvas state follows Gum's local coordinates, paint order, and intersecting clips.
  function visit(canvas: Canvas, node: Fragment) {
    if (node.clip) {
      const clip = node.clip
      if (clip.radius) canvas.clipRRect(rounded_rect(clip, clip.radius), kit.ClipOp.Intersect, true)
      else canvas.clipRect(rect_array(clip), kit.ClipOp.Intersect, true)
    }
    if (node.clip_path) canvas.clipPath(path_for(node.clip_path), kit.ClipOp.Intersect, true)
    for (const draw of node.draw) drawing_for(draw)(canvas)
    for (const child of node.children) {
      canvas.save()
      canvas.translate(child.offset.x, child.offset.y)
      if (child.transform) {
        const [a, b, c, d, e, f] = child.transform
        canvas.concat([a, c, e, b, d, f, 0, 0, 1])
      }
      visit(canvas, child.fragment)
      canvas.restore()
    }
  }

  const recorder = new kit.PictureRecorder()
  try {
    const { width, height } = fragment.size
    const canvas = recorder.beginRecording([0, 0, width, height])
    canvas.clipRect([0, 0, width, height], kit.ClipOp.Intersect, false)
    visit(canvas, prepare_render(fragment))
    return { picture: recorder.finishRecordingAsPicture(), skipped_text }
  } finally {
    recorder.delete()
    // Pictures retain their own references. Reuse only the current faces so
    // replacing a font provider cannot accumulate old typefaces in Wasm.
    for (const [data, font] of fonts) {
      if (used_fonts.has(data)) continue
      font.delete()
      fonts.delete(data)
    }
    for (const resource of resources.reverse()) resource.delete()
  }
}
