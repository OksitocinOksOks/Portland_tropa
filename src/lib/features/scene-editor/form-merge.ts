// The form of an open entry meets what the server has now: another device could change the entry meanwhile
import { joinNotes } from '../table/note-draft.svelte.ts'
import type { FormSnapshot } from './types.ts'

export type FormField = keyof FormSnapshot

// A map belongs to its location, so the two go together
export const FIELD_GROUPS: FormField[][] = [
  ['title'],
  ['alias'],
  ['sceneLineText'],
  ['masterNotes'],
  ['locationId', 'selectedMapId'],
  ['playerIds'],
  ['stats'],
]

export function isGroupEqual(group: FormField[], a: FormSnapshot, b: FormSnapshot): boolean {
  const read = (snapshot: FormSnapshot) =>
    JSON.stringify(
      group.map((field) => {
        const value = snapshot[field]
        if (field === 'title' || field === 'alias') return String(value).trim()
        if (value === null || typeof value === 'string') return value
        if (Array.isArray(value)) return [...value].sort()
        return [value.sleep, value.hunger, value.physical, value.mental]
      }),
    )
  return read(a) === read(b)
}

export function copyFields(target: FormSnapshot, source: FormSnapshot, fields: FormField[]): FormSnapshot {
  return { ...target, ...Object.fromEntries(fields.map((field) => [field, source[field]])) }
}

// base: what the form was opened or saved with; mine: what is in the form; server: what has just been read;
// sent: what this form sent last, its answer may be lost
export function mergeForm(base: FormSnapshot, mine: FormSnapshot, server: FormSnapshot, sent: FormSnapshot | null) {
  let form = mine
  // Changed here and there: only the master can choose
  const conflicts: FormField[] = []
  for (const group of FIELD_GROUPS) {
    if (isGroupEqual(group, server, base)) continue
    if (isGroupEqual(group, mine, base)) form = copyFields(form, server, group)
    else if (isGroupEqual(group, server, mine) || (sent && isGroupEqual(group, server, sent))) continue
    else if (group[0] === 'masterNotes')
      form = { ...form, masterNotes: joinNotes(server.masterNotes, mine.masterNotes) }
    else conflicts.push(...group)
  }
  return { form, conflicts }
}
