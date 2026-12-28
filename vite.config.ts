import { svelte } from '@sveltejs/vite-plugin-svelte'
import { defineConfig, type Plugin, type ResolvedConfig } from 'vite'
import { GAME, PRODUCTION_SUPABASE_URL, SITE_PATH } from './src/game/game.ts'

// The name is text: «&» or «<» in it must not become markup
const gameTitle = GAME.name.replaceAll('&', '&amp;').replaceAll('<', '&lt;')

// A local site has the same rights as the published one, so it must not reach the real game by accident.
// Only the deploy on GitHub builds the site with the production database
function checkDatabase({ env }: ResolvedConfig) {
  const url: string = env.VITE_SUPABASE_URL ?? ''
  if (url.toLowerCase().includes(new URL(PRODUCTION_SUPABASE_URL).hostname) && !process.env.GITHUB_ACTIONS)
    throw new Error(
      'Это адрес рабочей базы: локально сайт с ней не запускается и не собирается. ' +
        'Нужны ключи questroom-test в .env.test.local или npm run dev:local (README, «Запуск локально»).',
    )
  // Storybook reads this config too and needs no database
  if (!url && !process.env.STORYBOOK)
    throw new Error(
      'Не задан VITE_SUPABASE_URL. Локально: ключи questroom-test в .env.test.local и npm run dev, ' +
        'сборка — npm run build -- --mode test (README, «Запуск локально»). На GitHub: переменные репозитория.',
    )
}

// Not in configResolved: svelte-check only reads the config, without any keys
const databaseGuard: Plugin = {
  name: 'database-guard',
  configureServer: ({ config }) => checkDatabase(config),
  configurePreviewServer: ({ config }) => checkDatabase(config),
  buildStart() {
    checkDatabase(this.environment.config)
  },
}

// https://vite.dev/config/
export default defineConfig({
  base: SITE_PATH,
  // The minifier drops the notices of the libraries, and their licenses require to keep them
  build: { license: { fileName: 'third-party-licenses.md' } },
  plugins: [
    databaseGuard,
    svelte(),
    // The tab title in index.html comes from the game data
    { name: 'game-title', transformIndexHtml: (html) => html.replaceAll('%GAME_NAME%', () => gameTitle) },
  ],
})
