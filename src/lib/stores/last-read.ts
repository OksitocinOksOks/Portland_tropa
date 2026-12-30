// What the sections have read since the page was opened, for as long as it is open. Without a connection a section
// opened again shows it instead of an empty screen (docs/architecture.md). In memory only: a reload starts anew.
import { isConnectionKnownLost } from '../supabase/connection.ts'

let values = new Map<string, unknown>()

// undefined: never read, or the server can be asked
export function recall<T>(key: string): T | undefined {
  return isConnectionKnownLost() ? (values.get(key) as T | undefined) : undefined
}

// Belongs to the participant who was signed in when the read started: another one must not see it
export function startKeeping(): (key: string, value: unknown) => void {
  const current = values
  return (key, value) => void current.set(key, value)
}

// The participant does not play in this scene any more: nothing kept under its name may come back without a connection
export function forgetScene(sceneId: string) {
  for (const key of values.keys()) if (key.includes(sceneId)) values.delete(key)
}

export function forgetLastRead() {
  values = new Map()
}

// Files never change under their path, so a kept one is as good as a new one
export async function readFile(bucket: string, path: string, read: () => Promise<Blob>): Promise<Blob> {
  const key = `file:${bucket}:${path}`
  const kept = recall<Blob>(key)
  if (kept) return kept
  const keep = startKeeping()
  try {
    const file = await read()
    keep(key, file)
    return file
  } catch (error) {
    const last = recall<Blob>(key)
    if (last) return last
    throw error
  }
}
