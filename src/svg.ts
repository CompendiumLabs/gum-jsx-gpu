import { render_svg } from '@gum-jsx/core'
import type { Renderer } from './renderer'

// Native inline SVG is the reference backend. No React or event bindings.
export const svg_renderer: Renderer = {
  id: 'svg',
  label: 'SVG',
  preparation: 'SVG serialization',
  mounting: 'DOM parsing + layout',
  details: () => ({ precision: 3 }),
  prepare(fragment) {
    const markup = render_svg(fragment, { precision: 3 })
    let node: Element | null = null
    return {
      mount(host) {
        host.innerHTML = markup
        node = host.firstElementChild
      },
      dispose() { node?.remove() },
    }
  },
}
