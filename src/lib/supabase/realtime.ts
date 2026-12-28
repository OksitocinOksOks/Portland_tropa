import type { RealtimeChannel, RealtimeChannelOptions, SupabaseClient } from '@supabase/supabase-js'
import { reportConnectionDoubt } from './connection.ts'
import type { Database } from './database.types.ts'

// The pause doubles while the server keeps closing the channel right away
const MIN_REOPEN_DELAY_MS = 1000
const MAX_REOPEN_DELAY_MS = 30_000

interface ChannelOptions {
  params?: RealtimeChannelOptions
  // Adds the listeners. Runs again for every new channel
  listen: (channel: RealtimeChannel) => void
  onStatus?: (status: string, channel: RealtimeChannel) => void
}

// supabase.removeChannel is async: a channel of the same name opened before it is done would be the old one
const removals = new Map<string, Promise<unknown>>()

// Opens a channel with the token of the session and keeps it open; returns the cleanup.
// A channel joined without a token is a guest's: it stays silent for good. setAuth waits for the token (client.ts).
// When a token expires without a new one, the server closes the channel and the library does not open it again.
export function openChannel(
  client: SupabaseClient<Database>,
  topic: string,
  { params, listen, onStatus }: ChannelOptions,
): () => void {
  let channel: RealtimeChannel | undefined
  let reopenTimer: ReturnType<typeof setTimeout> | undefined
  let stopped = false
  let reopenDelay = MIN_REOPEN_DELAY_MS

  async function open() {
    await client.realtime.setAuth().catch(console.error)
    await removals.get(topic)
    if (stopped) return
    const opened = client.channel(topic, params)
    channel = opened
    listen(opened)
    const openedAt = Date.now()
    opened.subscribe((status) => {
      if (stopped || channel !== opened) return
      onStatus?.(status, opened)
      // On a table where nothing happens this is the only sign of a lost connection
      if (status !== 'SUBSCRIBED') reportConnectionDoubt()
      if (status === 'CLOSED') {
        channel = undefined
        if (Date.now() - openedAt > MAX_REOPEN_DELAY_MS) reopenDelay = MIN_REOPEN_DELAY_MS
        reopenTimer = setTimeout(() => void open(), reopenDelay)
        reopenDelay = Math.min(reopenDelay * 2, MAX_REOPEN_DELAY_MS)
      }
    })
  }
  void open()

  return () => {
    stopped = true
    clearTimeout(reopenTimer)
    if (!channel) return
    const removal = client
      .removeChannel(channel)
      .catch(console.error)
      .finally(() => {
        if (removals.get(topic) === removal) removals.delete(topic)
      })
    removals.set(topic, removal)
  }
}
