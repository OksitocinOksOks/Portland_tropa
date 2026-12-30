import type { SupabaseClient } from '@supabase/supabase-js'
import type { Page } from '@playwright/test'
import type { Database } from '../src/lib/supabase/database.types.ts'
import { clientFor, test, expect } from './fixtures.ts'
import { OTHER_PLAYER_ID, PLAYER_ID } from './test-profiles.ts'

// A scene for chosen players (docs/game-table.md): the others see the waiting screen and learn nothing.
// The rights themselves are in supabase/tests/scene-players.sql.

type Client = SupabaseClient<Database>

test.describe.configure({ timeout: 90_000 })

let cleanup: (() => PromiseLike<{ error: unknown }>)[] = []

// Every step runs even if an earlier one fails: a scene left active breaks the next runs
test.afterEach(async () => {
  const errors: unknown[] = []
  for (const step of cleanup.reverse()) {
    const { error } = await step()
    if (error) errors.push(error)
  }
  cleanup = []
  if (errors.length) throw new AggregateError(errors, 'e2e cleanup failed, remove e2e-* rows by hand')
})

async function must<T>(query: PromiseLike<{ data: T; error: unknown }>): Promise<NonNullable<T>> {
  const { data, error } = await query
  if (error) throw error
  if (data === null || data === undefined) throw new Error('Supabase returned no data')
  return data
}

async function run(query: PromiseLike<{ error: unknown }>) {
  const { error } = await query
  if (error) throw error
}

async function addScene(client: Client, playerIds: string[] | null) {
  const title = `e2e-${Date.now()}`
  const locationId = await must(
    client.rpc('save_location', { p_id: null, p_title: title, p_description: '', p_notes: '' }),
  )
  cleanup.push(() => client.from('locations').delete().eq('id', locationId))
  cleanup.push(async () => {
    const scenes = await must(client.from('scenes').select('id, status').like('title', `${title}%`))
    if (scenes.some((scene) => scene.status === 'active')) await run(client.rpc('complete_active_scene'))
    for (const scene of scenes) await run(client.rpc('delete_scene', { p_scene_id: scene.id }))
    return { error: null }
  })
  const scene = await must(
    client
      .from('scenes')
      .insert({ title, location_id: locationId, scene_line_text: `${title} строка`, player_ids: playerIds })
      .select('id')
      .single(),
  )
  return { title, locationId, sceneId: scene.id }
}

const table = (page: Page) => page.getByTestId('table-screen')
const inPanel = (page: Page, id: string) => page.locator(`[data-testid="master-panel-player"][data-profile-id="${id}"]`)
const inEditor = (page: Page, id: string) =>
  page.locator(`[data-testid="scene-editor-player"][data-profile-id="${id}"]`)
const material = (page: Page, title: string) => page.getByTestId('materials-card').filter({ hasText: title })

test('сцену видит только тот, кто в ней играет, состав меняется во время сцены', async ({ asMaster, asPlayer }) => {
  await Promise.all([asMaster.goto('./#/table'), asPlayer.goto('./#/table')])
  const master = await clientFor(asMaster)
  const player = await clientFor(asPlayer)
  const { title, sceneId } = await addScene(master, [OTHER_PLAYER_ID])
  await run(master.rpc('start_scene', { p_scene_id: sceneId }))
  await expect(table(asMaster)).toHaveAttribute('data-scene-state', 'active')
  await expect(asMaster.getByTestId('scene-players')).toBeVisible()

  // Nothing on the screen and nothing by a direct request
  const rollId = crypto.randomUUID()
  await run(master.rpc('record_roll', { p_id: rollId, p_value: 7, p_label: title, p_scene_id: sceneId }))
  await expect(asMaster.locator(`[data-roll-id="${rollId}"]`)).toBeVisible()
  await asPlayer.reload()
  await expect(asPlayer.getByTestId('waiting-view')).toBeVisible()
  await expect(table(asPlayer)).toHaveAttribute('data-scene-state', 'waiting')
  await expect(asPlayer.locator(`[data-roll-id="${rollId}"]`)).toHaveCount(0)
  expect(await must(player.from('scenes').select('id'))).toEqual([])
  expect(await must(player.from('table_state').select('active_scene_id'))).toEqual([])
  expect(await must(player.from('rolls').select('id').eq('id', rollId))).toEqual([])

  // Added: sees it at once
  await asMaster.getByTestId('master-panel-toggle').click()
  await inPanel(asMaster, PLAYER_ID).click()
  await expect(table(asPlayer)).toHaveAttribute('data-scene-state', 'active')
  await expect(asPlayer.getByTestId('scene-line-text')).toContainText(title)

  // Removed: loses it at once, and what the page has read does not come back without a connection
  await inPanel(asMaster, PLAYER_ID).click()
  await expect(table(asPlayer)).toHaveAttribute('data-scene-state', 'waiting')
  await expect(asPlayer.getByTestId('waiting-view')).toBeVisible()
  await asPlayer.getByTestId('header-materials-link').click()
  await expect(asPlayer.getByTestId('materials-screen')).toBeVisible()
  await asPlayer.context().setOffline(true)
  await asPlayer.getByTestId('header-table-link').click()
  await expect(table(asPlayer)).toBeVisible()
  await expect(asPlayer.getByTestId('connection-strip')).toBeVisible()
  await expect(table(asPlayer)).not.toContainText(title)
  await asPlayer.context().setOffline(false)

  // The same when the player is taken out while another section is open
  await inPanel(asMaster, PLAYER_ID).click()
  await expect(table(asPlayer)).toHaveAttribute('data-scene-state', 'active')
  await expect(table(asPlayer)).toContainText(title)
  await asPlayer.getByTestId('header-materials-link').click()
  await expect(asPlayer.getByTestId('materials-screen')).toBeVisible()
  const isTold = asPlayer.waitForResponse(
    async (response) => response.url().includes('/rest/v1/table_state') && (await response.text()) === '[]',
  )
  await inPanel(asMaster, PLAYER_ID).click()
  await isTold
  await asPlayer.context().setOffline(true)
  await asPlayer.getByTestId('header-table-link').click()
  await expect(asPlayer.getByTestId('connection-strip')).toBeVisible()
  await expect(table(asPlayer)).toHaveAttribute('data-scene-state', 'waiting')
  await expect(table(asPlayer)).not.toContainText(title)
  await asPlayer.context().setOffline(false)

  // Nobody is not a choice: the scene keeps its players
  await inPanel(asMaster, OTHER_PLAYER_ID).click()
  await expect(asMaster.getByTestId('master-panel-players-empty')).toBeVisible()
  const saved = await must(master.from('scenes').select('player_ids').eq('id', sceneId).single())
  expect(saved.player_ids).toEqual([OTHER_PLAYER_ID])
})

test('запуск открывает локацию только участникам, и она остаётся у них после сцены', async ({ asMaster, asPlayer }) => {
  await Promise.all([asMaster.goto('./#/table'), asPlayer.goto('./#/materials')])
  const master = await clientFor(asMaster)
  const own = await addScene(master, [PLAYER_ID])
  const readers = async (id: string) =>
    (await must(master.from('location_players').select('profile_id').eq('location_id', id))).map(
      (row) => row.profile_id,
    )
  await asMaster.reload()

  const ready = asMaster.locator(`[data-testid="ready-scene"][data-scene-id="${own.sceneId}"]`)
  await expect(ready.getByTestId('ready-scene-players')).toBeVisible()
  await ready.click()
  await asMaster.getByTestId('start-scene-button').click()
  await expect(asMaster.getByTestId('scene-start-location')).toBeVisible()
  await expect(material(asPlayer, own.title)).toHaveCount(0)
  await asMaster.getByTestId('scene-start-confirm').click()
  await expect(table(asMaster)).toHaveAttribute('data-scene-state', 'active')
  await expect(material(asPlayer, own.title)).toBeVisible()
  expect(await readers(own.locationId)).toEqual([PLAYER_ID])

  await asMaster.getByTestId('end-scene-button').click()
  await asMaster.getByTestId('end-scene-button').click()
  await expect(asMaster.getByTestId('waiting-view')).toBeVisible()
  await expect(material(asPlayer, own.title)).toBeVisible()

  // A scene of another player in another location leaves no trace here
  await new Promise((resolve) => setTimeout(resolve, 5))
  const foreign = await addScene(master, [OTHER_PLAYER_ID])
  await run(master.rpc('start_scene', { p_scene_id: foreign.sceneId }))
  await asPlayer.reload()
  await expect(material(asPlayer, own.title)).toBeVisible()
  await expect(material(asPlayer, foreign.title)).toHaveCount(0)
  expect(await readers(foreign.locationId)).toEqual([OTHER_PLAYER_ID])
})

test('бросок со смартфона без связи и поздний ответ на запрос остаются в кругу сцены', async ({
  asMaster,
  asPlayer,
}) => {
  await asPlayer.emulateMedia({ reducedMotion: 'reduce' })
  await asPlayer.setViewportSize({ width: 390, height: 844 })
  await asMaster.goto('./#/table')
  const master = await clientFor(asMaster)
  const { sceneId } = await addScene(master, [PLAYER_ID])
  await run(master.rpc('start_scene', { p_scene_id: sceneId }))
  await run(master.rpc('request_rolls', { p_profile_ids: [PLAYER_ID], p_label: 'e2e поздний ответ' }))
  cleanup.push(() => master.from('roll_requests').delete().eq('profile_id', PLAYER_ID))
  const isRead = asPlayer.waitForResponse(
    async (response) => response.url().includes('/rest/v1/table_state') && (await response.text()).includes(sceneId),
  )
  await asPlayer.goto('./#/table')
  await isRead
  await asPlayer.getByTestId('compact-tab-roll').click()
  await expect(asPlayer.getByTestId('roll-request')).toBeVisible()

  // The first roll answers the request, the second one is the player's own
  await asPlayer.context().setOffline(true)
  const waiting = asPlayer.locator('[data-roll-id][data-waiting="true"]')
  await asPlayer.getByTestId('roll-button').click()
  await expect(waiting).toHaveCount(1)
  await expect(asPlayer.getByTestId('roll-request')).toHaveCount(0)
  await asPlayer.getByTestId('roll-button').click()
  await expect(waiting).toHaveCount(2)
  const ids = await waiting.evaluateAll((rows) => rows.map((row) => row.getAttribute('data-roll-id')!))
  await run(master.rpc('complete_active_scene'))
  await asPlayer.context().setOffline(false)
  await expect(waiting).toHaveCount(0, { timeout: 20_000 })
  const rolls = await must(master.from('rolls').select('player_ids').in('id', ids))
  expect(rolls).toEqual([{ player_ids: [PLAYER_ID] }, { player_ids: [PLAYER_ID] }])
})

test('доступ к локации меняется, когда среди знающих есть убранный из игры, и он его сохраняет', async ({
  asMaster,
}) => {
  await asMaster.goto('./#/materials')
  const master = await clientFor(asMaster)
  const { title, locationId } = await addScene(master, null)
  await run(master.rpc('set_location_access', { p_location_id: locationId, p_profile_ids: [OTHER_PLAYER_ID] }))
  // Called by the Edge Function, so the generated types leave it out
  const untyped = master as unknown as SupabaseClient
  await run(untyped.rpc('archive_player', { p_id: OTHER_PLAYER_ID }))
  cleanup.push(() => untyped.rpc('restore_player', { p_id: OTHER_PLAYER_ID, p_icons: [] }))
  await asMaster.reload()
  await material(asMaster, title).click()
  await asMaster.getByTestId('materials-access-toggle').click()
  await asMaster.locator(`[data-testid="materials-recipient"][data-profile-id="${PLAYER_ID}"]`).click()
  await asMaster.getByTestId('materials-recipients-save').click()
  const readers = async () =>
    (await must(master.from('location_players').select('profile_id').eq('location_id', locationId)))
      .map((row) => row.profile_id)
      .sort()
  await expect.poll(readers).toEqual([PLAYER_ID, OTHER_PLAYER_ID].sort())
})

test('в редакторе выбирают, кто играет: выбор сохраняется, без игроков сцену не сохранить', async ({ asMaster }) => {
  await asMaster.goto('./#/scene-editor')
  const master = await clientFor(asMaster)
  const { sceneId } = await addScene(master, null)
  const saved = async () =>
    (await must(master.from('scenes').select('player_ids').eq('id', sceneId).single())).player_ids
  await asMaster.reload()
  const entry = asMaster.locator(`[data-testid="scene-editor-list-item"][data-entry-id="${sceneId}"]`)
  await entry.click()
  const everyone = inEditor(asMaster, 'all')
  await expect(everyone.locator('input')).toBeChecked()
  await expect(entry.getByTestId('scene-editor-list-players')).toHaveCount(0)

  await everyone.click()
  await expect(asMaster.getByTestId('scene-editor-players-empty')).toBeVisible()
  await expect(asMaster.getByTestId('scene-editor-save-button')).toBeDisabled()
  expect(await saved()).toBeNull()

  await inEditor(asMaster, PLAYER_ID).click()
  await expect.poll(saved).toEqual([PLAYER_ID])
  await expect(entry.getByTestId('scene-editor-list-players')).toBeVisible()
  await asMaster.reload()
  await entry.click()
  await expect(inEditor(asMaster, PLAYER_ID).locator('input')).toBeChecked()
  await expect(inEditor(asMaster, OTHER_PLAYER_ID).locator('input')).not.toBeChecked()

  await everyone.click()
  await expect.poll(saved).toBeNull()
})
