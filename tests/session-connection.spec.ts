// The session when its token expires and the server cannot be reached (docs/login.md, «Ошибки»)
import type { Page } from '@playwright/test'
import { test, expect } from './fixtures.ts'
import { mockRealtime } from './realtime-mock.ts'
import { PLAYER_ID, PLAYER_PASSWORD } from './test-profiles.ts'

const TOKEN_URL = '**/auth/v1/token?grant_type=refresh_token'
// supabase-js repeats a refresh for up to 30 s before it gives up
const REFRESH_GIVES_UP = { timeout: 45_000 }
// Well under the minute for which supabase-js keeps a failed refresh
const RECOVERY = { timeout: 20_000 }

const table = (page: Page) => page.getByTestId('table-screen')

// An own session: a refresh rotates the token, and the saved sessions are shared by other tests
async function signIn(page: Page) {
  await page.goto('./')
  await page.locator(`[data-testid="profile-tile"][data-profile-id="${PLAYER_ID}"]`).click()
  await page.getByTestId('password-input').fill(PLAYER_PASSWORD)
  await page.getByTestId('login-submit').click()
  await expect(table(page)).toBeVisible()
}

const expireToken = (page: Page) =>
  page.evaluate(() => {
    const key = Object.keys(localStorage).find((name) => name.startsWith('sb-') && name.endsWith('-auth-token'))!
    localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key)!), expires_at: 1 }))
  })

// Requests for the data that went out without the token of the participant, and the successful reads of the rolls
function watchRequests(page: Page) {
  const watched = { guest: [] as string[], rolls: 0 }
  page.on('request', (request) => {
    const isData = /\/(rest|storage|functions)\/v1\//.test(request.url()) && request.method() !== 'OPTIONS'
    if (isData && !request.headers().authorization?.startsWith('Bearer ey')) watched.guest.push(request.url())
  })
  page.on('response', (response) => {
    if (response.url().includes('/rest/v1/rolls') && response.ok()) watched.rolls += 1
  })
  return watched
}

test('токен истёк на открытом столе без связи: гостевых запросов нет, стол оживает сам', async ({ page }) => {
  test.setTimeout(120_000)
  const realtime = await mockRealtime(page)
  await signIn(page)
  await expect(page.getByTestId('scene-line')).toBeVisible()

  let refreshes = 0
  await page.route(TOKEN_URL, (route) => {
    refreshes += 1
    return route.abort()
  })
  await expireToken(page)
  const watched = watchRequests(page)
  // The first event may come before the channels are open
  await expect(async () => {
    realtime.insert('rolls', { id: 'no-such-roll' })
    expect(refreshes).toBeGreaterThan(0)
  }).toPass()
  await expect(page.getByTestId('connection-strip')).toBeVisible(REFRESH_GIVES_UP)
  expect(watched).toEqual({ guest: [], rolls: 0 })

  await page.unroute(TOKEN_URL)
  await expect.poll(() => watched.rolls, RECOVERY).toBeGreaterThan(0)
  await expect(page.getByTestId('connection-strip')).toHaveCount(0, RECOVERY)
  expect(watched.guest).toEqual([])
  await expect(table(page)).toBeVisible()
})

test('сайт открыт с истёкшим токеном без связи: «Нет связи с сервером» пропадает само', async ({ page }) => {
  test.setTimeout(120_000)
  await signIn(page)
  await page.route(TOKEN_URL, (route) => route.abort())
  await expireToken(page)
  const watched = watchRequests(page)
  // A channel joined as a guest would stay silent after the connection is back
  const joins: string[] = []
  page.on('websocket', (socket) =>
    socket.on('framesent', ({ payload }) => {
      if (String(payload).includes('phx_join')) joins.push(String(payload))
    }),
  )
  await page.reload()
  await expect(page.getByTestId('connection-strip')).toBeVisible(REFRESH_GIVES_UP)
  expect(watched).toEqual({ guest: [], rolls: 0 })
  expect(joins).toEqual([])

  await page.unroute(TOKEN_URL)
  await expect(page.getByTestId('connection-strip')).toHaveCount(0, RECOVERY)
  await expect.poll(() => watched.rolls, RECOVERY).toBeGreaterThan(0)
  await expect.poll(() => joins.some((join) => join.includes('questroom-game-table')), RECOVERY).toBe(true)
  expect(joins.filter((join) => !join.includes('"access_token":"ey'))).toEqual([])
  expect(watched.guest).toEqual([])
})

test('сервер отклонил продление: экран выбора профиля, а не ожидание связи', async ({ page }) => {
  const realtime = await mockRealtime(page)
  await signIn(page)
  await page.route(TOKEN_URL, (route) =>
    route.fulfill({ status: 400, json: { code: 400, error_code: 'refresh_token_not_found', msg: 'Invalid token' } }),
  )
  await expireToken(page)
  const tile = page.locator(`[data-testid="profile-tile"][data-profile-id="${PLAYER_ID}"]`)
  await expect(async () => {
    realtime.insert('rolls', { id: 'no-such-roll' })
    await expect(tile).toBeEnabled({ timeout: 1000 })
  }).toPass()
})

test('сервер закрыл каналы стола: они открываются снова, и новые события доходят', async ({ asPlayer: page }) => {
  const realtime = await mockRealtime(page)
  await page.goto('./#/table')
  await expect(page.getByTestId('scene-line')).toBeVisible()
  const watched = watchRequests(page)
  const readsAfterEvent = async () => {
    const before = watched.rolls
    realtime.insert('rolls', { id: 'no-such-roll' })
    await expect.poll(() => watched.rolls, { timeout: 2000 }).toBeGreaterThan(before)
  }
  await expect(readsAfterEvent).toPass()
  realtime.closeChannels()
  await expect(readsAfterEvent).toPass({ timeout: 10_000 })
})

const SERVER_URL = /\/(auth|rest)\/v1\//
// A request that is never answered, as on a connection that has died
const hang = () => {}

test('сервер замолчал: «Нет связи» не позже 5 с после первой ошибки', async ({ asPlayer: page }) => {
  const realtime = await mockRealtime(page)
  await page.goto('./#/table')
  await expect(page.getByTestId('scene-line')).toBeVisible()
  await page.waitForLoadState('networkidle')
  await page.route(SERVER_URL, hang)
  realtime.closeChannels()
  const strip = page.getByTestId('connection-strip')
  await expect(strip).toBeVisible({ timeout: 5000 })
  await page.unroute(SERVER_URL)
  await expect(strip).toHaveCount(0, RECOVERY)
})

test('связь пропала молча, а на странице ничего не делают: «Нет связи» появляется само', async ({ asPlayer: page }) => {
  test.setTimeout(60_000)
  const realtime = await mockRealtime(page)
  await page.goto('./#/table')
  await expect(page.getByTestId('scene-line')).toBeVisible()
  await page.waitForLoadState('networkidle')
  await page.route(SERVER_URL, hang)
  realtime.silence()
  // Two heartbeats of Realtime and one check of the server
  await expect(page.getByTestId('connection-strip')).toBeVisible({ timeout: 26_000 })
})

test('один запрос не дошёл, а сервер отвечает: «Нет связи» не появляется', async ({ asPlayer: page }) => {
  const realtime = await mockRealtime(page)
  await page.goto('./#/table')
  await expect(page.getByTestId('scene-line')).toBeVisible()
  await page.waitForLoadState('networkidle')
  await page.route('**/rest/v1/rolls*', (route) => route.abort(), { times: 1 })
  // The check of the server, and then of the session
  const checked = page.waitForResponse('**/auth/v1/user')
  realtime.insert('rolls', { id: 'no-such-roll' })
  await checked
  await expect(page.getByTestId('connection-strip')).toHaveCount(0)
})

const USER_URL = '**/auth/v1/user'

// The server answers the short check, but the check of the session does not get through
test('проверка сессии не дошла до сервера: «Нет связи» появляется', async ({ asPlayer: page }) => {
  const realtime = await mockRealtime(page)
  await page.goto('./#/table')
  await expect(page.getByTestId('scene-line')).toBeVisible()
  await page.waitForLoadState('networkidle')
  await page.route(USER_URL, (route) => route.abort())
  await page.route('**/rest/v1/rolls*', (route) => route.abort(), { times: 1 })
  realtime.insert('rolls', { id: 'no-such-roll' })
  await expect(page.getByTestId('connection-strip')).toBeVisible({ timeout: 5000 })
})

test('сервер замолчал, пока идёт долгая проверка сессии: «Нет связи» не ждёт её', async ({ asPlayer: page }) => {
  const realtime = await mockRealtime(page)
  await page.goto('./#/table')
  await expect(page.getByTestId('scene-line')).toBeVisible()
  await page.waitForLoadState('networkidle')
  await page.route(USER_URL, hang)
  await page.route('**/rest/v1/rolls*', (route) => route.abort(), { times: 1 })
  const asked = page.waitForRequest(USER_URL)
  realtime.insert('rolls', { id: 'no-such-roll' })
  await asked
  await page.route(SERVER_URL, hang)
  realtime.closeChannels()
  await expect(page.getByTestId('connection-strip')).toBeVisible({ timeout: 5000 })
})

// The section is open and works, but the check of the session has no answer yet
for (const { name, hash, add, field } of [
  { name: 'статья', hash: '#/materials', add: 'materials-add', field: 'materials-body-input' },
  { name: 'досье', hash: '#/characters', add: 'character-add', field: 'character-name' },
  { name: 'сцена', hash: '#/scene-editor', add: 'scene-editor-create-button', field: 'scene-editor-title-input' },
]) {
  test(`связь вернулась сама: набранное остаётся, ${name}`, async ({ asMaster: page }) => {
    let fail = () => {}
    const typed = new Promise<void>((resolve) => (fail = resolve))
    await page.route(USER_URL, async (route) => {
      await typed
      await route.abort()
    })
    await page.goto(`./${hash}`)
    if (name === 'статья') await page.getByTestId('materials-tab-world').click()
    await page.getByTestId(add).click()
    await page.getByTestId(field).fill('Набранный текст')
    fail()
    const strip = page.getByTestId('connection-strip')
    await expect(strip).toBeVisible()
    await page.unroute(USER_URL)
    await expect(strip).toHaveCount(0, RECOVERY)
    // The screens read their data again after that
    await page.waitForLoadState('networkidle')
    await expect(page.getByTestId(field)).toHaveValue('Набранный текст')
  })
}

for (const { hash, error, loaded } of [
  { hash: '#/characters', error: 'character-error', loaded: 'character-card' },
  { hash: '#/scene-editor', error: 'scene-editor-feedback', loaded: 'scene-editor-create-button' },
]) {
  test(`раздел без связи не загрузился и читает данные сам, когда она вернулась: ${hash}`, async ({
    asMaster: page,
  }) => {
    await page.route(/\/(auth|rest)\/v1\//, (route) => route.abort())
    await page.goto(`./${hash}`)
    await expect(page.getByTestId('connection-strip')).toBeVisible(RECOVERY)
    await expect(page.getByTestId(error)).toHaveAttribute('role', 'alert', RECOVERY)
    await page.unroute(/\/(auth|rest)\/v1\//)
    await expect(page.getByTestId('connection-strip')).toHaveCount(0, RECOVERY)
    await expect(page.getByTestId(error)).toHaveCount(0)
    await expect(page.getByTestId(loaded).first()).toBeEnabled()
  })
}
