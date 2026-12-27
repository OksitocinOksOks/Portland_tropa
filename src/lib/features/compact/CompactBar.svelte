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
        <SecondaryButton
          wide
          data-testid="compact-section-characters"
          onclick={() => closeMenu(() => router.navigateTo('characters'))}
        >
          <Icon name="person" />Персонажи
        </SecondaryButton>
        <SecondaryButton
          wide
          data-testid="compact-section-materials"
          onclick={() => closeMenu(() => router.navigateTo('materials'))}
        >
          <Icon name="document" />Материалы
        </SecondaryButton>
        <SecondaryButton wide href="#/about" target="_blank" data-testid="compact-about" onclick={() => closeMenu()}>
          <Icon name="info" />О проекте
        </SecondaryButton>
        <SecondaryButton wide data-testid="logout-button" onclick={() => closeMenu(onlogout)}>
          <Icon name="logout" />Выйти
        </SecondaryButton>
        <p class="compact-menu-hint">
          {isMaster
            ? 'Стол, «Редактор сцен», «Игроки» и правка записей открываются'
            : 'Полный стол с картой и фото открывается'} на экране от {MIN_W} × {MIN_H} px.
        </p>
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
    background: color-mix(in srgb, var(--bg) 42%, transparent);
  }

  .compact-menu {
    position: absolute;
    inset: auto 0 100%;
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 14px;
    max-height: calc(100cqh - 72px);
    overflow-y: auto;
    overscroll-behavior: contain;
    border-radius: var(--radius-l) var(--radius-l) 0 0;
    background: var(--phone-chrome);
    animation: compact-menu-rise 160ms ease-out;
  }

  .compact-menu-hint {
    margin: 0;
    color: var(--text-2);
    font: 400 12px/1.4 var(--font-text);
    text-align: center;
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
</style>
