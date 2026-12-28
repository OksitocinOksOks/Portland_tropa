// The open table without a connection (docs/game-table.md, «Стол без связи»; docs/rolls.md, «Бросок без связи»)
import type { BrowserContext, Page } from '@playwright/test'
import { clientFor, test, expect } from './fixtures.ts'
import { mockRealtime } from './realtime-mock.ts'
import { PLAYER_ID, PLAYER_PASSWORD } from './test-profiles.ts'

const RECOVERY = { timeout: 20_000 }

const strip = (page: Page) => page.getByTestId('connection-strip')
const waitingRolls = (page: Page) => page.locator('[data-roll-id][data-waiting="true"]')

interface SentRoll {
  p_id: string
  p_value: number
  p_label?: string
  p_request_id?: string
}

// The log of the server: a repeated id is written down once
async function mockRolls(page: Page | BrowserContext, requests: object[] = []) {
  const server = { calls: [] as SentRoll[], rows: [] as { id: string }[], requests, loseAnswer: false }
  await page.route('**/rest/v1/rolls*', (route) => route.fulfill({ json: server.rows }))
  await page.route('**/rest/v1/roll_requests*', (route) => route.fulfill({ json: server.requests }))
  await page.route('**/rest/v1/rpc/record_roll', (route) => {
    const sent: SentRoll = route.request().postDataJSON()
    server.calls.push(sent)
    const row = server.rows.find(({ id }) => id === sent.p_id) ?? {
      id: sent.p_id,
      created_at: new Date().toISOString(),
      profile_id: PLAYER_ID,
      value: sent.p_value,
      label: sent.p_label ?? null,
      stat_value: null,
    }
    if (!server.rows.includes(row)) server.rows = [row, ...server.rows]
    server.requests = []
    if (server.loseAnswer) {
      server.loseAnswer = false
      return route.abort()
    }
    return route.fulfill({ json: row })
  })
  return server
}

async function openTable(page: Page) {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('./#/table')
  await expect(page.getByTestId('roll-log')).toHaveAttribute('data-loaded', 'true')
  await expect(page.getByTestId('character-card')).toBeVisible()
}

test('без связи стол остаётся, бросок ждёт отправки и записывается один раз', async ({ asPlayer: page }) => {
  await mockRealtime(page)
  const request = {
    id: '00000000-0000-4000-8000-000000000001',
    created_at: new Date().toISOString(),
    profile_id: PLAYER_ID,
    label: 'Удача',
    stat: null,
  }
  const server = await mockRolls(page, [request])
  await openTable(page)
  await expect(page.getByTestId('roll-request')).toBeVisible()

  await page.context().setOffline(true)
  await expect(strip(page)).toBeVisible()

  await page.getByTestId('roll-button').click()
  await expect(waitingRolls(page)).toHaveCount(1)
  // The request is answered here, though the server does not know it yet
  await expect(page.getByTestId('roll-request')).toHaveCount(0)
  await expect(page.getByTestId('roll-button')).toBeEnabled()
  await page.getByTestId('roll-button').click()
  await expect(waitingRolls(page)).toHaveCount(2)
  expect(server.calls).toEqual([])

  server.loseAnswer = true
  await page.context().setOffline(false)
  await expect(strip(page)).toHaveCount(0, RECOVERY)
  await expect.poll(() => server.rows.length, RECOVERY).toBe(2)
  await expect(waitingRolls(page)).toHaveCount(0, RECOVERY)
  await expect(page.locator('[data-roll-id]')).toHaveCount(2)
  // In the order they were thrown; the first one answered the request
  const [second, first] = server.rows
  expect(server.calls[0]).toMatchObject({ p_id: first.id, p_request_id: request.id })
  expect(server.calls.at(-1)).toMatchObject({ p_id: second.id })
  expect(server.calls.at(-1)?.p_request_id).toBeUndefined()
})

test('бросок, который не успел уйти, отправляется после нового открытия сайта', async ({ asPlayer: page }) => {
  await mockRealtime(page)
  const server = await mockRolls(page)
  await page.route('**/rest/v1/rpc/record_roll', (route) => route.abort())
  await openTable(page)
  await page.getByTestId('roll-button').click()
  await expect(waitingRolls(page)).toHaveCount(1, RECOVERY)
  const id = await waitingRolls(page).getAttribute('data-roll-id')
  // One failed request is not a lost connection
  await expect(strip(page)).toHaveCount(0)

  await page.unroute('**/rest/v1/rpc/record_roll')
  await mockRolls(page)
  const sent = page.waitForRequest('**/rest/v1/rpc/record_roll')
  await page.reload()
  expect((await sent).postDataJSON().p_id).toBe(id)
  await expect(waitingRolls(page)).toHaveCount(0)
  expect(server.calls).toEqual([])
  await page.reload()
  await expect(page.getByTestId('roll-log')).toHaveAttribute('data-loaded', 'true')
  expect(await page.evaluate(() => Object.keys(localStorage).filter((key) => key.includes('.roll.')))).toEqual([])
})

for (const { name, onServer, expected } of [
  { name: 'заметка без связи уходит сама', onServer: 'Было', expected: 'Было и стало' },
  {
    name: 'заметка с другого устройства не теряется',
    onServer: 'Другое',
    expected: 'Другое\n\n— Написано без связи —\nБыло и стало',
  },
]) {
  test(name, async ({ asPlayer: page }) => {
    await mockRealtime(page)
    let content = 'Было'
    await page.route('**/rest/v1/character_notes*', (route) => {
      if (route.request().method() === 'GET') return route.fulfill({ json: [{ profile_id: PLAYER_ID, content }] })
      content = route.request().postDataJSON().content
      return route.fulfill({ status: 201 })
    })
    await openTable(page)
    const field = page.getByTestId('character-notes')
    await expect(field).toHaveValue('Было')
    await page.context().setOffline(true)
    await expect(strip(page)).toBeVisible()
    await field.fill('Было и стало')
    await expect(page.getByTestId('character-pane').getByTestId('saved-mark')).toHaveAttribute('data-waiting', 'true')
    content = onServer

    // Another section and back: the text is kept in the browser
    await page.getByTestId('header-characters-link').click()
    await expect(page.getByTestId('character-error')).toBeVisible()
    await expect(strip(page)).toBeVisible()
    await page.getByTestId('header-table-link').click()
    // The table shows what it had
    await expect(page.getByTestId('roll-log')).toHaveAttribute('data-loaded', 'true')
    await expect(page.getByTestId('character-stat').first()).toBeVisible()
    await expect(field).toHaveValue('Было и стало')

    await page.context().setOffline(false)
    await expect(strip(page)).toHaveCount(0, RECOVERY)
    await expect.poll(() => content, RECOVERY).toBe(expected)
    await expect(field).toHaveValue(expected)
    expect(await page.evaluate(() => Object.keys(localStorage).filter((key) => key.includes('.note.')))).toEqual([])
  })
}

// Neither answer comes from Auth itself: they say nothing about the session
for (const status of [429, 403]) {
  test(`сбой броска и ответ ${status} на проверку сессии не выкидывают со стола`, async ({ asPlayer: page }) => {
    await mockRealtime(page)
    await mockRolls(page)
    await openTable(page)
    await page.route('**/rest/v1/rpc/record_roll', (route) => route.fulfill({ status: 503, body: '' }))
    await page.route('**/auth/v1/user', (route) => route.fulfill({ status, json: { message: 'Blocked' } }))
    const checked = page.waitForResponse('**/auth/v1/user')
    await page.getByTestId('roll-button').click()
    await checked
    await expect(waitingRolls(page)).toHaveCount(1, RECOVERY)
    await expect(page.getByTestId('table-screen')).toBeVisible()

    await page.unroute('**/auth/v1/user')
    await page.unroute('**/rest/v1/rpc/record_roll')
    await mockRolls(page)
    await expect(waitingRolls(page)).toHaveCount(0, RECOVERY)
  })
}

test('мастер без связи не управляет столом', async ({ asMaster: page }) => {
  await mockRealtime(page)
  await openTable(page)
  const step = page.getByTestId('character-stat-step').first()
  await expect(page.getByTestId('hidden-roll-button')).toBeEnabled()
  await page.context().setOffline(true)
  await expect(strip(page)).toBeVisible()
  await expect(step).toBeDisabled()
  await expect(page.getByTestId('hidden-roll-button')).toBeDisabled()
  await expect(page.getByTestId('roll-request-open')).toBeDisabled()
  await expect(page.getByTestId('roll-button')).toBeEnabled()
  await page.context().setOffline(false)
  await expect(strip(page)).toHaveCount(0, RECOVERY)
  await expect(page.getByTestId('hidden-roll-button')).toBeEnabled()
})

test('редактор сцен без связи ждёт сеть без кнопки и лишних запросов и дописывает правку сам', async ({
  asMaster: page,
}) => {
  test.setTimeout(75_000)
  await mockRealtime(page)
  const client = await (async () => {
    await page.goto('./#/scene-editor')
    return clientFor(page)
  })()
  const { data: location } = await client.from('locations').insert({ title: 'Локация 1' }).select('id').single()
  const { data: scene } = await client
    .from('scenes')
    .insert({ location_id: location!.id, title: 'Сцена 1' })
    .select('id')
    .single()
  try {
    await page.reload()
    await page.locator(`[data-testid="scene-editor-list-item"][data-entry-id="${scene!.id}"]`).click()
    const field = page.getByTestId('scene-editor-title-input')
    await expect(field).toHaveValue('Сцена 1')
    await page.context().setOffline(true)
    await expect(strip(page)).toBeVisible()
    await field.fill('Сцена 2')
    const feedback = page.getByTestId('scene-editor-feedback')
    await expect(feedback.getByTestId('connection-wait')).toBeVisible()
    await expect(page.getByTestId('scene-editor-retry-button')).toHaveCount(0)

    // Reads that were on their way are over: only the check of the connection is left, one request in 5 s
    await page.waitForTimeout(3000)
    const requests: string[] = []
    page.on('request', (request) => requests.push(request.url()))
    await page.waitForTimeout(11_000)
    expect(requests.length).toBeGreaterThan(0)
    expect(requests.length).toBeLessThanOrEqual(3)

    await page.context().setOffline(false)
    await expect(strip(page)).toHaveCount(0, RECOVERY)
    await expect(feedback).toHaveCount(0, RECOVERY)
    await expect
      .poll(async () => (await client.from('scenes').select('title').eq('id', scene!.id).single()).data?.title)
      .toBe('Сцена 2')
  } finally {
    await client.rpc('delete_scene', { p_scene_id: scene!.id })
    await client.from('locations').delete().eq('id', location!.id)
  }
})

for (const { name, offline, remote, notes, expected } of [
  {
    name: 'другое поле с другого устройства остаётся',
    offline: { title: 'Сцена без связи' },
    remote: { scene_line_text: 'Строка новее' },
    expected: { title: 'Сцена без связи', line: 'Строка новее', notes: 'Заметка 1' },
  },
  {
    name: 'то же поле ждёт решения мастера',
    offline: { title: 'Сцена без связи' },
    remote: { title: 'Сцена новее' },
    expected: { title: 'Сцена новее', line: 'Строка 1', notes: 'Заметка 1' },
  },
  {
    name: 'в заметках остаются оба текста',
    offline: { notes: 'Заметка без связи' },
    notes: 'Заметка новее',
    expected: {
      title: 'Сцена 1',
      line: 'Строка 1',
      notes: 'Заметка новее\n\n— Написано без связи —\nЗаметка без связи',
    },
  },
  {
    name: 'нетронутая форма обновляется',
    offline: {},
    remote: { scene_line_text: 'Строка новее' },
    expected: { title: 'Сцена 1', line: 'Строка новее', notes: 'Заметка 1' },
  },
] as {
  name: string
  offline: { title?: string; notes?: string }
  remote?: { title?: string; scene_line_text?: string }
  notes?: string
  expected: { title: string; line: string; notes: string }
}[]) {
  test(`редактор сцен после обрыва: ${name}`, async ({ asMaster: page }) => {
    await page.goto('./#/scene-editor')
    await expect(page.getByTestId('scene-editor-create-button')).toBeEnabled()
    const master = await clientFor(page)
    const { data: location } = await master.from('locations').insert({ title: 'Локация 1' }).select('id').single()
    const { data: scene } = await master
      .from('scenes')
      .insert({ location_id: location!.id, title: 'Сцена 1', scene_line_text: 'Строка 1' })
      .select('id')
      .single()
    const id = scene!.id
    const saved = async () => {
      const { data } = await master.from('scenes').select('title, scene_line_text').eq('id', id).single()
      const { data: note } = await master.from('scene_master_notes').select('content').eq('scene_id', id).single()
      return { title: data?.title, line: data?.scene_line_text, notes: note?.content }
    }
    try {
      await master.from('scene_master_notes').upsert({ scene_id: id, content: 'Заметка 1' })
      await page.reload()
      await page.locator(`[data-testid="scene-editor-list-item"][data-entry-id="${id}"]`).click()
      const title = page.getByTestId('scene-editor-title-input')
      const line = page.getByTestId('scene-editor-line-input')
      await expect(title).toHaveValue('Сцена 1')
      await page.context().setOffline(true)
      await expect(strip(page)).toBeVisible()
      if (offline.title) await title.fill(offline.title)
      if (offline.notes) await page.getByTestId('scene-editor-notes-input').fill(offline.notes)
      if (remote) await master.from('scenes').update(remote).eq('id', id)
      if (notes) await master.from('scene_master_notes').upsert({ scene_id: id, content: notes })

      await page.context().setOffline(false)
      await expect(strip(page)).toHaveCount(0, RECOVERY)
      await expect(line).toHaveValue(expected.line)
      await expect.poll(saved, RECOVERY).toEqual(expected)
      const note = page.getByTestId('scene-editor-save-note')
      if (!(offline.title && remote?.title)) {
        await expect(note).toHaveCount(0)
        // The next edit must not bring back an old value of another field
        await title.fill('Сцена позже')
        await expect.poll(saved).toEqual({ ...expected, title: 'Сцена позже' })
        return
      }
      await expect(note).toBeVisible()
      await expect(title).toHaveValue('Сцена без связи')
      // Neither leaving the field nor another edit sends it
      await line.fill('Строка 2')
      await expect.poll(saved).toEqual({ ...expected, line: 'Строка 2' })
      await expect(note).toBeVisible()
      await page.getByTestId('scene-editor-save-button').click()
      await expect.poll(saved).toEqual({ ...expected, line: 'Строка 2', title: 'Сцена без связи' })
      await expect(note).toHaveCount(0)
    } finally {
      await page.context().setOffline(false)
      await master.rpc('delete_scene', { p_scene_id: id })
      await master.from('locations').delete().eq('id', location!.id)
    }
  })
}

const SECTIONS = [
  { hash: '#/materials', shown: 'materials-card' },
  { hash: '#/characters', shown: 'character-card' },
  { hash: '#/scene-editor', shown: 'scene-editor-list-item' },
  { hash: '#/players', shown: 'players-card' },
]

test('без связи разделы, открытые раньше, показывают загруженное', async ({ asMaster: page }) => {
  await page.goto('./#/table')
  await expect(page.getByTestId('table-screen')).toBeVisible()
  const master = await clientFor(page)
  const { data: location, error } = await master
    .from('locations')
    .insert({ title: `e2e-offline-${Date.now()}` })
    .select('id')
    .single()
  if (error) throw error
  const { data: scene, error: sceneError } = await master
    .from('scenes')
    .insert({ location_id: location.id, title: 'e2e-offline' })
    .select('id')
    .single()
  if (sceneError) throw sceneError
  try {
    const open = (hash: string) => page.evaluate((next) => void (window.location.hash = next), hash)
    for (const { hash, shown } of SECTIONS) {
      await open(hash)
      await expect(page.getByTestId(shown).first()).toBeVisible()
    }
    await open('#/table')
    await expect(page.getByTestId('character-stat').first()).toBeVisible()
    await page.context().setOffline(true)
    await expect(strip(page)).toBeVisible()
    for (const { hash, shown } of SECTIONS) {
      await open(hash)
      await expect(page.getByTestId(shown).first()).toBeVisible()
      await expect(strip(page)).toBeVisible()
    }
    await expect(page.locator('[role="alert"]')).toHaveCount(0)
  } finally {
    await page.context().setOffline(false)
    await master.rpc('delete_scene', { p_scene_id: scene.id })
    await master.from('locations').delete().eq('id', location.id)
  }
})

// An own session: signing out ends it
test('после «Выйти» загруженное без связи не показывается', async ({ page }) => {
  const signIn = async () => {
    await page.locator(`[data-testid="profile-tile"][data-profile-id="${PLAYER_ID}"]`).click()
    await page.getByTestId('password-input').fill(PLAYER_PASSWORD)
    await page.getByTestId('login-submit').click()
    await expect(page.getByTestId('character-stat').first()).toBeVisible()
  }
  await page.goto('./')
  await signIn()
  await page.getByTestId('header-characters-link').click()
  await expect(page.getByTestId('character-card').first()).toBeVisible()
  await page.getByTestId('logout-button').click()
  await signIn()
  await page.context().setOffline(true)
  await expect(strip(page)).toBeVisible()
  await page.getByTestId('header-characters-link').click()
  await expect(page.getByTestId('character-error')).toBeVisible()
  await expect(page.getByTestId('character-card')).toHaveCount(0)
})
