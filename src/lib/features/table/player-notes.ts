import { gameTable } from '../../stores/game-table.svelte.ts'
import { NoteDraft } from './note-draft.svelte.ts'

// Both layouts can be mounted at once. Keep one queue across tab changes and rotations.
let draft: NoteDraft | undefined

export function getPlayerNotes() {
  return (draft ??= new NoteDraft(
    (id, value) => gameTable.saveCharacterNotes(id, value),
    (error) => gameTable.reportError(error),
  ))
}

export function disposePlayerNotes() {
  void draft?.dispose()
  draft = undefined
}
