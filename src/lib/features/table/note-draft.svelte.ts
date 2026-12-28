// A text field that saves itself: about 500 ms after the last keystroke, on blur and when it switches to
// another record. While a record has unsaved text, values from the server do not overwrite it.
import { isRecordGone, toAppError } from '../../supabase/errors.ts'
import { SavedNotice } from '../../ui/saved-notice.svelte.ts'
import type { NoteStore, UnsentNote } from './note-store.ts'

const SAVE_DELAY_MS = 500
// ponytail: fixed delay, no backoff, as in reloader.ts
const RETRY_DELAY_MS = 5000

// Every draft on screen, so an action that freezes the records (ending a scene) can save them all first
const drafts = new Set<NoteDraft>()

// Resolves to false if any text could not be saved; the draft has already reported the error
export async function flushAllDrafts(): Promise<boolean> {
  const results = await Promise.all([...drafts].map((draft) => draft.flush()))
  return results.every(Boolean)
}

interface NoteDraftOptions {
  // False without a connection and after signing out: nothing is sent, the owner calls flush when it may be
  canSend?: () => boolean
  // Notes only: the text outlives the page, and before a late save the server is asked for its own text
  store?: NoteStore
  load?: (key: string) => Promise<string>
}

// Both texts stay: the one written meanwhile on another device and the one that waited here
export function joinNotes(server: string, waited: string): string {
  if (!server.trim() || waited.includes(server)) return waited
  if (server.includes(waited)) return server
  return `${server}\n\n— Написано без связи —\n${waited}`
}

export class NoteDraft {
  value = $state('')
  // The text on the screen has not reached the server
  unsent = $state(false)
  // The last try has not reached the server, the next one comes by itself
  delayed = $state(false)
  // For SavedMark: the text on the screen has just reached the server
  readonly saved = new SavedNotice()
  #key: string | null = null
  #serverValue = ''
  // Unsaved text per record. An entry leaves only after its save succeeds, so a failed save of a record
  // the user already left is retried by the next flush.
  #pending = new Map<string, UnsentNote>()
  // Texts that have waited for the connection: another device may have written there meanwhile
  #late = new Set<string>()
  // Saves run one at a time: an older text can never land after a newer one
  #queue: Promise<boolean> = Promise.resolve(true)
  #timer: ReturnType<typeof setTimeout> | undefined
  #disposed = false
  #save: (key: string, value: string) => Promise<void>
  #onError: (error: unknown) => void
  #options: NoteDraftOptions

  constructor(
    save: (key: string, value: string) => Promise<void>,
    onError: (error: unknown) => void,
    options: NoteDraftOptions = {},
  ) {
    this.#save = save
    this.#onError = onError
    this.#options = options
    for (const [key, note] of options.store?.read() ?? []) {
      this.#pending.set(key, note)
      this.#late.add(key)
    }
    drafts.add(this)
  }

  // Saves what is left and forgets the draft; call when its field leaves the screen
  // A disposed draft stays in the set until its last save ends, so flushAllDrafts still waits for it.
  dispose(): Promise<boolean> {
    this.#disposed = true
    const saved = this.flush()
    void saved.finally(() => drafts.delete(this))
    return saved
  }

  // Binds the draft to a record (a profile, an NPC, a scene) and takes the server's text when it is safe
  sync(key: string | null, serverValue: string) {
    if (key !== this.#key) {
      void this.flush()
      this.#key = key
      this.delayed = false
      this.saved.hide()
    }
    this.#serverValue = serverValue
    this.#show()
  }

  input(value: string) {
    this.value = value
    if (this.#key === null) return
    this.#keep(this.#key, { value, known: this.#pending.get(this.#key)?.known ?? [this.#serverValue] })
    this.unsent = true
    this.saved.hide()
    clearTimeout(this.#timer)
    this.#timer = setTimeout(() => void this.flush(), SAVE_DELAY_MS)
  }

  // Drops unsaved texts of all the other records: they accept no writes any more, and one failed save holds back the rest
  keepOnly(key: string | null) {
    for (const other of [...this.#pending.keys()]) if (other !== key) this.#forget(other)
  }

  flush(): Promise<boolean> {
    clearTimeout(this.#timer)
    this.#queue = this.#queue.then(() => this.#savePending())
    return this.#queue
  }

  #show() {
    const note = this.#key === null ? undefined : this.#pending.get(this.#key)
    this.value = note?.value ?? this.#serverValue
    this.unsent = note !== undefined
  }

  #keep(key: string, note: UnsentNote) {
    this.#pending.set(key, note)
    this.#options.store?.write(key, note)
  }

  #forget(key: string) {
    const note = this.#pending.get(key)
    this.#pending.delete(key)
    this.#late.delete(key)
    if (note) this.#options.store?.remove(key, note.value)
  }

  // A text that has waited is joined with what another device has written meanwhile, if it has
  async #meetServer(key: string) {
    const { load } = this.#options
    if (!load || !this.#late.has(key)) return
    const server = await load(key)
    const note = this.#pending.get(key)
    if (!note || note.known.includes(server) || note.value === server) return
    this.#keep(key, { value: joinNotes(server, note.value), known: [server] })
    if (key === this.#key) this.#show()
  }

  #canSend(): boolean {
    return this.#options.canSend?.() ?? true
  }

  async #savePending(): Promise<boolean> {
    let ok = true
    for (const key of [...this.#pending.keys()]) {
      if (!this.#canSend()) {
        for (const waiting of this.#pending.keys()) this.#late.add(waiting)
        return false
      }
      let value: string | undefined
      try {
        await this.#meetServer(key)
        const note = this.#pending.get(key)
        // Dropped by keepOnly meanwhile
        if (!note) continue
        value = note.value
        await this.#save(key, value)
      } catch (error) {
        const note = this.#pending.get(key)
        // Dropped by keepOnly while the save was running: nobody waits for it
        if (!note) continue
        // Signed out meanwhile: a refusal is meant for a guest, the text waits for its author
        if (!this.#canSend()) {
          this.#late.add(key)
          return false
        }
        const { kind } = toAppError(error)
        if (kind === 'network' || kind === 'rate-limit') {
          // The answer may be all that is lost
          this.#late.add(key)
          if (value !== undefined) this.#keep(key, { ...note, known: [...note.known, value] })
          if (!this.#disposed) this.#timer = setTimeout(() => void this.flush(), RETRY_DELAY_MS)
          this.delayed = true
          // «Ждёт отправки» stands over a text that is kept in the browser
          if (this.#options.store) console.error(error)
          else this.#onError(error)
          return false
        }
        if (this.#options.store && key !== this.#key && isRecordGone(error)) this.#forget(key)
        // The text stays for the next keystroke or blur, and does not hold back the others
        this.#onError(error)
        ok = false
        continue
      }
      this.delayed = false
      this.#late.delete(key)
      // Typing during the save left a newer text: it stays for the next save
      const note = this.#pending.get(key)
      if (note && note.value !== value) {
        this.#keep(key, { value: note.value, known: [value] })
        continue
      }
      this.#forget(key)
      if (key === this.#key) {
        this.#serverValue = value
        this.unsent = false
        this.saved.show()
      }
    }
    return ok
  }
}
