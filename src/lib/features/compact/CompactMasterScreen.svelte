<script lang="ts">
  // The master's view for a smartphone: the conversations of the anonym and the NPCs, and «Ещё». «Персонажи» and
  // «Материалы» are sections of their own, from the same bar. Behaviour: docs/smartphone.md
  import '../phone/phone.css'
  import '../table/table.css'
  import './compact.css'
  import { onDestroy, untrack } from 'svelte'
  import { router } from '../../router/router.svelte.ts'
  import { phone } from '../../stores/phone.svelte.ts'
  import { TableAssetUrls } from '../table/table-assets.svelte.ts'
  import CompactBar from './CompactBar.svelte'
  import CompactPhone from './CompactPhone.svelte'
  import { compactNav, useCompactSteps, type CompactTab } from './compact-nav.svelte.ts'

  let { onlogout }: { onlogout: () => void } = $props()

  const assets = new TableAssetUrls()
  // A conversation and a new message take the whole screen
  const stepOpen = $derived(phone.isOpen && (phone.screen === 'chat' || phone.screen === 'compose'))

  // The phone is open for as long as its tab is. App may close it from outside: after a window that has just become
  // small, for example
  $effect(() => {
    if (!phone.isOpen && phone.profileId === 'master') untrack(() => phone.open({ owner: 'master' }))
  })

  useCompactSteps(
    () => true,
    () => (stepOpen ? 1 : 0),
    () => phone.showScreen('messages'),
  )

  onDestroy(() => {
    phone.close()
    assets.dispose()
  })

  function selectTab(tab: CompactTab) {
    if (tab === 'characters' || tab === 'materials') {
      router.navigateTo(tab)
      return
    }
    compactNav.tab = tab
    if (tab !== 'messages') return
    if (!phone.isOpen) phone.open({ owner: 'master' })
    phone.showScreen('messages')
  }
</script>

<div class="compact-player" data-testid="compact-master" data-tab="messages">
  <CompactPhone
    {assets}
    label="Телефон мастера"
    ownerLabel="Телефон мастера"
    unread={phone.unreadCount('master')}
    canCompose
  />

  <CompactBar {onlogout} profileId="master" onselect={selectTab} />
</div>
