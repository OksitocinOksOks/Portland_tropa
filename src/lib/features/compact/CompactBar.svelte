<script lang="ts">
  import type { ProfileId } from '../../repositories/profiles.ts'
  import { router } from '../../router/router.svelte.ts'
  import { gameTable } from '../../stores/game-table.svelte.ts'
  import { handouts } from '../../stores/handouts.svelte.ts'
  import { phone } from '../../stores/phone.svelte.ts'
  import Icon from '../../ui/Icon.svelte'
  import SecondaryButton from '../../ui/SecondaryButton.svelte'
  import { MIN_H, MIN_W } from '../../viewport/viewport.svelte.ts'
  import { afterCompactStep } from './history-entries.ts'
  import BottomTabs, { type BottomTab } from '../../ui/BottomTabs.svelte'
  import { compactNav, type CompactTab } from './compact-nav.svelte.ts'

  interface Props {
    profileId: ProfileId
    onlogout: () => void
    inSection?: boolean
    onselect: (tab: CompactTab) => void
  }

  let { profileId, inSection = false, onlogout, onselect }: Props = $props()

  const sections = [
    { route: 'characters', icon: 'person', label: 'Персонажи' },
    { route: 'materials', icon: 'document', label: 'Материалы' },
  ] as const
  const isMaster = $derived(profileId === 'master')
  const tabs = $derived<BottomTab<CompactTab>[]>(
    isMaster
      ? [
          { id: 'messages', icon: 'message', label: 'Переписки', count: phone.unreadCount('master') },
          { id: 'characters', icon: 'person', label: 'Персонажи' },
          { id: 'materials', icon: 'document', label: 'Материалы', count: handouts.fresh.length },
          { id: 'more', icon: 'more', label: 'Ещё' },
        ]
      : [
          { id: 'messages', icon: 'message', label: 'Переписки', count: phone.unreadCount(`player:${profileId}`) },
          { id: 'stats', icon: 'sliders', label: 'Показатели', count: gameTable.unseenStatChanges.length },
          { id: 'handouts', icon: 'document', label: 'Находки', count: handouts.fresh.length },
          { id: 'roll', icon: 'd20', label: 'Бросок', count: gameTable.rollRequests.length ? 1 : 0 },
          { id: 'more', icon: 'more', label: 'Ещё' },
        ],
  )
  const current = $derived(inSection || compactNav.menuOpen ? 'more' : compactNav.tab)

  function closeMenu(action?: () => void) {
    compactNav.menuOpen = false
    if (action) afterCompactStep(action)
  }

  function selectTab(tab: CompactTab) {
    if (tab === 'more') compactNav.menuOpen = !compactNav.menuOpen
    else if (compactNav.menuOpen) closeMenu(() => onselect(tab))
    else onselect(tab)
  }

  function handleKey(event: KeyboardEvent) {
    if (event.key === 'Escape' && compactNav.menuOpen) {
      event.preventDefault()
      event.stopPropagation()
      closeMenu()
    }
  }
</script>

<svelte:window onkeydowncapture={handleKey} />

{#if !compactNav.stepOpen}
  <div class="compact-bar">
    {#if compactNav.menuOpen}
      <button
        type="button"
        class="compact-menu-backdrop"
        aria-label="Закрыть меню"
        data-testid="compact-menu-backdrop"
        onclick={() => closeMenu()}
      ></button>
      <nav class="compact-menu" data-testid="compact-menu" aria-label="Ещё">
        <div class="compact-menu-sections">
          {#each sections as section (section.route)}
            <button
              type="button"
              class="compact-menu-tile"
              data-testid={`compact-section-${section.route}`}
              aria-current={router.route === section.route ? 'page' : undefined}
              onclick={() => closeMenu(() => router.navigateTo(section.route))}
            >
              <Icon name={section.icon} />{section.label}
            </button>
          {/each}
        </div>
        <p class="compact-menu-hint">
          {isMaster
            ? 'Стол, «Редактор сцен», «Игроки» и правка записей открываются'
            : 'Полный стол с картой и фото открывается'} на экране от {MIN_W}&nbsp;×&nbsp;{MIN_H}&nbsp;px.
        </p>
        <div class="compact-menu-actions">
          <SecondaryButton plain href="#/about" target="_blank" data-testid="compact-about" onclick={() => closeMenu()}>
            <Icon name="info" />О проекте
          </SecondaryButton>
          <SecondaryButton plain tone="danger" data-testid="logout-button" onclick={() => closeMenu(onlogout)}>
            <Icon name="logout" />Выйти
          </SecondaryButton>
        </div>
      </nav>
    {/if}
    <div class="compact-bar-tabs">
      <BottomTabs {tabs} {current} label="Разделы" testIdPrefix="compact-tab" onselect={selectTab} />
    </div>
  </div>
{/if}

<style>
  .compact-bar {
    position: relative;
    flex: none;
    z-index: 4;
  }

  .compact-bar-tabs {
    position: relative;
  }

  .compact-menu-backdrop {
    position: fixed;
    inset: 0;
    border: none;
    background: color-mix(in srgb, var(--bg) 60%, transparent);
  }

  .compact-menu {
    position: absolute;
    inset: auto 0 100%;
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 16px 16px 8px;
    border-top: 1px solid var(--line);
    max-height: calc(100cqh - 72px);
    overflow-y: auto;
    overscroll-behavior: contain;
    border-radius: var(--radius-l) var(--radius-l) 0 0;
    background: var(--phone-chrome);
    animation: compact-menu-rise 160ms ease-out;
  }

  .compact-menu-sections {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px;
  }

  .compact-menu-tile {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 10px;
    height: 96px;
    padding: 0;
    border: 0;
    border-radius: var(--radius-m);
    background: var(--phone-bubble-in);
    box-shadow: inset 0 0 0 1px var(--line);
    color: var(--text-title);
    font: 500 15px/1.2 var(--font-text);
    cursor: pointer;

    :global(svg) {
      width: 28px;
      height: 28px;
      color: var(--cyan-text);
    }
  }

  .compact-menu-tile[aria-current='page'] {
    background: var(--phone-avatar);
    box-shadow: inset 0 0 0 1px var(--red);

    :global(svg) {
      color: var(--text-title);
    }
  }

  .compact-menu-tile:focus-visible {
    outline: 2px solid var(--cyan);
    outline-offset: 2px;
  }

  .compact-menu-actions {
    display: flex;
    justify-content: space-between;
    margin: 0 -8px;
    border-top: 1px solid var(--line);
  }

  .compact-menu-hint {
    margin: 0;
    color: var(--text-muted);
    font: 400 12px/1.5 var(--font-text);
    text-align: left;
  }

  @keyframes compact-menu-rise {
    from {
      transform: translateY(100%);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .compact-menu {
      animation: none;
    }
  }

  @media (hover: hover) {
    .compact-menu-tile:hover:not([aria-current]) {
      box-shadow: inset 0 0 0 1px var(--cyan);
    }
  }
</style>
