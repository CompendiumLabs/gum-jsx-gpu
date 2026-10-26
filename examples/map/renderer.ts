import type { Fragment } from '@gum-jsx/core'

// Each sample prepares fresh backend resources from the same laid-out scene.
export interface PreparedRender {
  mount(host: HTMLElement): void
  dispose(): void
}

export interface Renderer {
  id: string
  label: string
  preparation: string
  mounting: string
  initialize?(fragment: Fragment): Promise<void>
  details?(): Record<string, unknown>
  dispose?(): void
  prepare(fragment: Fragment): PreparedRender | Promise<PreparedRender>
}
