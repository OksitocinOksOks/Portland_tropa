// Own rolls on their way to the server (docs/rolls.md, «Бросок без связи»). They are kept in the browser until the
// server has them, so a closed tab loses nothing. The id is given here: a roll sent twice is written down once.
import { recordRoll, type RollLabel, type TableRoll } from '../repositories/game-table.ts'
import type { ProfileId } from '../repositories/profiles.ts'
import { supabase } from '../supabase/client.ts'
import { toAppError } from '../supabase/errors.ts'
import { auth } from './auth.svelte.ts'

export interface OutboxRoll {
  id: string
  createdAt: string
  value: number
  label: RollLabel | null
  requestId: string | null
  // The scene on the table at that moment: it decides who sees the roll, however late it is sent.
  // null: there was none. undefined: the table has not been read yet, so nobody here knows.
  sceneId?: string | null
}

// The server does not find such a scene and shows the roll only to its author and the master
const UNKNOWN_SCENE_ID = '00000000-0000-0000-0000-000000000000'

// waiting: not sent because of the connection, it will be sent later
export type RollResult = 'sent' | 'waiting' | 'refused'

interface OutboxHandlers {
  onSent: (roll: TableRoll, sent: OutboxRoll) => void
  onRefused: (error: unknown, refused: OutboxRoll, waited: boolean) => void
}

const STORAGE_PREFIX = 'questroom.roll.'
// ponytail: fixed delay, no backoff, as in reloader.ts
const RETRY_DELAY_MS = 5000

let owner: ProfileId | null = null
let rolls = $state.raw<OutboxRoll[]>([])
// A roll that goes through at once is never shown as waiting
let waitingIds = $state.raw<ReadonlySet<string>>(new Set())
const results = new Map<string, (result: RollResult) => void>()
let handlers: OutboxHandlers = { onSent: () => {}, onRefused: () => {} }
let sending = false
let retryTimer: ReturnType<typeof setTimeout> | undefined

// One key per roll: two tabs never write over each other's rolls
const storageKey = (id: string) => `${STORAGE_PREFIX}${owner}.${id}`

function isOutboxRoll(value: unknown): value is OutboxRoll {
  if (typeof value !== 'object' || value === null) return false
  const { id, createdAt, value: number, label, requestId, sceneId } = value as Record<string, unknown>
  return (
    typeof id === 'string' &&
    typeof createdAt === 'string' &&
    !Number.isNaN(Date.parse(createdAt)) &&
    typeof number === 'number' &&
    (label === null || (typeof label === 'object' && typeof (label as RollLabel).text === 'string')) &&
    (requestId === null || typeof requestId === 'string') &&
    (sceneId === undefined || sceneId === null || typeof sceneId === 'string')
  )
}

function readStored(profileId: ProfileId): OutboxRoll[] {
  const stored: OutboxRoll[] = []
  for (const key of Object.keys(localStorage)) {
    if (!key.startsWith(`${STORAGE_PREFIX}${profileId}.`)) continue
    try {
      const roll: unknown = JSON.parse(localStorage.getItem(key) ?? 'null')
      if (isOutboxRoll(roll)) stored.push(roll)
    } catch (error) {
      console.error(error)
    }
  }
  return stored.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
}

function settle(id: string, result: RollResult) {
  results.get(id)?.(result)
  results.delete(id)
}

function remove(id: string, result: RollResult) {
  localStorage.removeItem(storageKey(id))
  rolls = rolls.filter((roll) => roll.id !== id)
  waitingIds = new Set([...waitingIds].filter((item) => item !== id))
  settle(id, result)
}

// The connection is lost: what has not been answered yet waits, and the participant sees it in the log
function holdAll() {
  if (rolls.some((roll) => !waitingIds.has(roll.id))) waitingIds = new Set(rolls.map((roll) => roll.id))
  for (const { id } of rolls) settle(id, 'waiting')
}

// One at a time, in the order they were thrown
async function sendAll() {
  if (sending) return
  sending = true
  clearTimeout(retryTimer)
  const sender = owner
  try {
    // The session decides whose roll it is, so somebody else's queue must not go out with it
    while (rolls.length && sender === owner && auth.profileId === owner) {
      // Sent when the connection is back: App calls sendAll then
      if (auth.connectionError) return holdAll()
      const roll = rolls[0]
      try {
        // Sent at once, it belongs to what is on the table now, and the server knows that. After a wait that scene may be over
        const isSceneLost = roll.sceneId === undefined && waitingIds.has(roll.id)
        const saved = await recordRoll(supabase, isSceneLost ? { ...roll, sceneId: UNKNOWN_SCENE_ID } : roll)
        if (sender !== owner) return
        remove(roll.id, 'sent')
        handlers.onSent(saved, roll)
      } catch (error) {
        if (sender !== owner) return
        const { kind } = toAppError(error)
        // forbidden: the function refuses only a stranger, so it is the token or something on the way to the server
        if (kind !== 'server' && kind !== 'not-found') {
          console.error(error)
          holdAll()
          retryTimer = setTimeout(() => void sendAll(), RETRY_DELAY_MS)
          return
        }
        const waited = waitingIds.has(roll.id)
        remove(roll.id, 'refused')
        handlers.onRefused(error, roll, waited)
      }
    }
  } finally {
    sending = false
    // Somebody else has signed in while the last answer was on its way
    if (sender !== owner) void sendAll()
  }
}

export const rollOutbox = {
  // Rolls left in this browser by the participant, from this visit or an earlier one
  open(profileId: ProfileId) {
    if (owner === profileId) return
    holdAll()
    owner = profileId
    rolls = readStored(profileId)
    waitingIds = new Set(rolls.map((roll) => roll.id))
  },

  listen(next: OutboxHandlers) {
    handlers = next
  },

  sendAll,
  holdAll,

  // Resolves when the server has answered, or when it is clear that the roll has to wait
  add(roll: OutboxRoll): Promise<RollResult> {
    const result = new Promise<RollResult>((resolve) => results.set(roll.id, resolve))
    try {
      localStorage.setItem(storageKey(roll.id), JSON.stringify(roll))
    } catch (error) {
      // The storage is full or closed: the roll lives as long as the page
      console.error(error)
    }
    rolls = [...rolls, roll]
    if (auth.connectionError) holdAll()
    else void sendAll()
    return result
  },

  // A re-read has brought it: the server has it, only the answer was lost
  confirm(ids: ReadonlySet<string>): OutboxRoll[] {
    const confirmed = rolls.filter((roll) => ids.has(roll.id))
    for (const { id } of confirmed) remove(id, 'sent')
    return confirmed
  },

  has(id: string): boolean {
    return rolls.some((roll) => roll.id === id)
  },
  // The request is answered here, though the server may not know it yet
  hasRequest(requestId: string): boolean {
    return rolls.some((roll) => roll.requestId === requestId)
  },
  // Newest first
  get waiting(): OutboxRoll[] {
    return rolls.filter((roll) => waitingIds.has(roll.id)).reverse()
  },
}
