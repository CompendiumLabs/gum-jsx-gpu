import type { CanvasKit, Canvas, Paint, Path, SkPicture } from 'canvaskit-wasm'
import type { Drawing, Fragment, PathCommand, PixelRect, RectRadii } from '@gum-jsx/core'
import { prepare_render } from '@gum-jsx/core/output'

type Resource = { delete(): void }
type VectorDraw = Extract<Drawing, { kind: 'path' | 'rect' | 'ellipse' }>

// Skia rects store edges; rounded rects append each corner's x/y radii.
function rect_array(rect: PixelRect): number[] {
  return [rect.x, rect.y, rect.x + rect.width, rect.y + rect.height]
}

function rounded_rect(rect: PixelRect, radius: RectRadii): number[] {
  const corners = 'x' in radius ? [radius, radius, radius, radius]
    : [radius.tl, radius.tr, radius.br, radius.bl]
  return [...rect_array(rect), ...corners.flatMap(corner => [corner.x, corner.y])]
}

// Record fresh commands each sample. Caches only share objects within this recording.
export function record_fragment(kit: CanvasKit, fragment: Fragment): {
  picture: SkPicture; skipped_text: number
} {
  const resources: Resource[] = []
  const paths = new Map<readonly PathCommand[], Path>()
  const drawings = new Map<Drawing, (canvas: Canvas) => void>()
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
    if (draw.kind === 'text') {
      // The benchmark has no live text; outlined glyphs already arrive as paths.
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
    // The completed picture retains its own references to paths, paints, and images.
    for (const resource of resources.reverse()) resource.delete()
  }
}
