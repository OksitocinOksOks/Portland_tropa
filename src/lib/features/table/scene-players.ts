// Who plays in a scene and who knows its location (docs/game-table.md, «Сцена для выбранных игроков»).
// In both lists null stands for everyone, also for the players who join later.
import type { ProfileId } from '../../repositories/profiles.ts'
import { profiles } from '../../stores/profiles.svelte.ts'

export type PlayerList = ProfileId[] | null

// Players in the game, in the common order. A removed one stays in the list and waits for the return.
export const activeIn = (list: PlayerList): ProfileId[] =>
  list ? profiles.playerIds.filter((id) => list.includes(id)) : profiles.playerIds

export const namesIn = (list: PlayerList) =>
  activeIn(list)
    .map((id) => profiles.nameOf(id))
    .join(', ')

// What the choice of players in the picker means: all of them are everyone
export function toPlayerList(chosen: ProfileId[], previous: PlayerList): PlayerList {
  if (chosen.length && profiles.playerIds.every((id) => chosen.includes(id))) return null
  return [...activeIn(chosen), ...(previous ?? []).filter((id) => !profiles.playerIds.includes(id))]
}

// A scene without players cannot be saved
export const hasPlayers = (list: PlayerList) => !list || activeIn(list).length > 0

export function describeScenePlayers(list: PlayerList): string {
  if (!list) return 'играют все'
  return `только ${namesIn(list) || 'те, кого сейчас нет в игре'}`
}

// Those who know the location but do not play: a map or a photo opened in the scene reaches them in «Материалы»
export const outsidersOf = (scenePlayers: PlayerList, readers: PlayerList): ProfileId[] =>
  scenePlayers ? activeIn(readers).filter((id) => !scenePlayers.includes(id)) : []

export function outsidersWarning(outsiders: ProfileId[]) {
  const [know, see] = outsiders.length > 1 ? ['знают', 'увидят'] : ['знает', 'увидит']
  return `${namesIn(outsiders)} тоже ${know} эту локацию и ${see} её открытые карты и фото. Что показывать рано, загружай как фото сцены.`
}
