import type { Fragment } from '@gum-jsx/core'
import type { PreparedRender, Renderer } from './renderer'

export type Sample = {
  cleanup_ms: number; prepare_ms: number; mount_ms: number; submit_ms: number; frame_ms: number
}

// Abort hidden-tab samples instead of recording throttled animation-frame waits.
export function next_frame(): Promise<void> {
  return new Promise((resolve, reject) => {
    if (document.hidden) { reject(new Error('Keep this tab visible while measuring.')); return }
    const changed = () => {
      if (!document.hidden) return
      cancelAnimationFrame(id)
      document.removeEventListener('visibilitychange', changed)
      reject(new Error('Measurement interrupted: the tab was hidden.'))
    }
    const id = requestAnimationFrame(() => {
      document.removeEventListener('visibilitychange', changed)
      resolve()
    })
    document.addEventListener('visibilitychange', changed)
  })
}

// Frame elapsed includes scheduling and a paint opportunity, not a GPU timer.
export async function measure_render(renderer: Renderer, fragment: Fragment,
  host: HTMLElement, previous?: PreparedRender) {
  // Teardown belongs to the previous backend, not whichever one is drawn next.
  const cleanup_start = performance.now()
  previous?.dispose()
  const cleanup_ms = performance.now() - cleanup_start
  await next_frame()
  const start = performance.now()
  const prepared = await renderer.prepare(fragment)
  const ready = performance.now()
  try {
    prepared.mount(host)
    host.getBoundingClientRect()
    const mounted = performance.now()
    await next_frame()
    await next_frame()
    const sample: Sample = {
      cleanup_ms, prepare_ms: ready - start, mount_ms: mounted - ready,
      submit_ms: mounted - start, frame_ms: performance.now() - start,
    }
    return { prepared, sample }
  } catch (error) {
    prepared.dispose()
    throw error
  }
}

// Keep raw samples in exports; percentiles summarize only measured repetitions.
export function summarize(samples: Sample[]) {
  const keys: (keyof Sample)[] = ['prepare_ms', 'mount_ms', 'submit_ms', 'frame_ms']
  return Object.fromEntries(keys.map(key => {
    const values = samples.map(sample => sample[key]).sort((a, b) => a - b)
    const middle = Math.floor(values.length / 2)
    const median = values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2
    return [key, { median, p95: values[Math.ceil(values.length * 0.95) - 1] }]
  })) as Record<keyof Sample, { median: number; p95: number }>
}
