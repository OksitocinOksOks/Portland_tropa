// Re-reads one piece of data on demand: a Realtime event only says that something changed (docs/architecture.md)
import { recall, startKeeping } from './last-read.ts'

// ponytail: fixed delay, no backoff, as in table-state.svelte.ts
const RETRY_DELAY_MS = 5000

export interface Reloader {
  reload: () => Promise<void>
  dispose: () => void
}

// The latest started read wins; a failed latest read retries after a pause.
// keepAs: under this name the value outlives the section, and without a connection it is applied until a read succeeds
export function createReloader<T>(
  read: () => Promise<T>,
  apply: (value: T) => void,
  onError: (error: unknown) => void,
  keepAs?: () => string | null,
): Reloader {
  let version = 0
  let disposed = false
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  // The name of what has been applied: nothing older may take its place
  let appliedKey: string | null = null

  function applyKept(key: string | null) {
    if (!key || key === appliedKey) return
    const kept = recall<T>(key)
    if (kept === undefined) return
    appliedKey = key
    apply(kept)
  }

  async function reload() {
    if (disposed) return
    clearTimeout(retryTimer)
    const current = ++version
    const key = keepAs?.() ?? null
    const keep = startKeeping()
    applyKept(key)
    try {
      const value = await read()
      if (disposed || current !== version) return
      if (key) keep(key, value)
      appliedKey = key
      apply(value)
    } catch (error) {
      if (disposed || current !== version) return
      // Scheduled first: onError may dispose the reloader
      retryTimer = setTimeout(() => void reload(), RETRY_DELAY_MS)
      applyKept(key)
      onError(error)
    }
  }

  return {
    reload,
    dispose() {
      disposed = true
      version += 1
      clearTimeout(retryTimer)
    },
  }
}
