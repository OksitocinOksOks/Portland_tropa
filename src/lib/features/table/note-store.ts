// Unsent notes kept in the browser until the server has them (docs/game-table.md, «Стол без связи»)
import type { ProfileId } from '../../repositories/profiles.ts'

// known: what the server may hold without anybody else having written there: the text before the edit, and the texts
// sent without an answer
export interface UnsentNote {
  value: string
  known: string[]
}

export interface NoteStore {
  read: () => Map<string, UnsentNote>
  write: (key: string, note: UnsentNote) => void
  // Leaves a newer text of another tab
  remove: (key: string, value: string) => void
}

function isUnsentNote(value: unknown): value is UnsentNote {
  if (typeof value !== 'object' || value === null) return false
  const { value: text, known } = value as Record<string, unknown>
  return typeof text === 'string' && Array.isArray(known) && known.every((item) => typeof item === 'string')
}

// One key per record: two tabs never write over each other's notes. The scope keeps the kinds of notes apart.
export function browserNoteStore(profileId: ProfileId, scope: string): NoteStore {
  const prefix = `questroom.note.${profileId}.${scope}.`
  return {
    read() {
      const notes = new Map<string, UnsentNote>()
      for (const key of Object.keys(localStorage)) {
        if (!key.startsWith(prefix)) continue
        try {
          const note: unknown = JSON.parse(localStorage.getItem(key) ?? 'null')
          if (isUnsentNote(note)) notes.set(key.slice(prefix.length), note)
        } catch (error) {
          console.error(error)
        }
      }
      return notes
    },
    write(key, note) {
      try {
        localStorage.setItem(prefix + key, JSON.stringify(note))
      } catch (error) {
        // The storage is full or closed: the text lives as long as the page
        console.error(error)
      }
    },
    remove(key, value) {
      try {
        const stored: unknown = JSON.parse(localStorage.getItem(prefix + key) ?? 'null')
        if (isUnsentNote(stored) && stored.value !== value) return
      } catch (error) {
        console.error(error)
      }
      localStorage.removeItem(prefix + key)
    },
  }
}
