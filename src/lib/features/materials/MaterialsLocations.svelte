<script lang="ts">
  import { isWindowTooSmall } from '../../viewport/viewport.svelte.ts'
  import { onMount, untrack, type Snippet } from 'svelte'
  import {
    listLocationScenes,
    listMaterialLocations,
    setLocationReaders,
    type LocationScene,
    type MaterialLocation,
  } from '../../repositories/locations.ts'
  import type { ProfileId } from '../../repositories/profiles.ts'
  import { MaterialsFeed } from '../../stores/materials-feed.svelte.ts'
  import { supabase } from '../../supabase/client.ts'
  import { countLabel } from '../scene-editor/format.ts'
  import { editorPlace } from '../scene-editor/editor-place.svelte.ts'
  import { activeIn, toPlayerList } from '../table/scene-players.ts'
  import type { TableAssetUrls } from '../table/table-assets.svelte.ts'
  import type { LeaveGuard } from './leave-guard.svelte.ts'
  import MaterialsBrowser from './MaterialsBrowser.svelte'
  import MaterialsImageViewer, { type ViewerImage } from './MaterialsImageViewer.svelte'
  import MaterialsLocationForm from './MaterialsLocationForm.svelte'
  import MaterialsLocationView from './MaterialsLocationView.svelte'
  import MaterialsRecipients from './MaterialsRecipients.svelte'
  import MaterialsTool from './MaterialsTool.svelte'
  import { MaterialsPanel } from './panel.svelte.ts'
  import { describeLocationReaders, isLocationOpen } from './recipients.ts'

  interface Props {
    isMaster: boolean
    guard: LeaveGuard
    assets: TableAssetUrls
    tabs: Snippet
  }
  let { isMaster, guard, assets, tabs }: Props = $props()

  const feed = new MaterialsFeed(async (): Promise<{ locations: MaterialLocation[]; scenes: LocationScene[] }> => {
    const [locations, scenes] = await Promise.all([
      listMaterialLocations(supabase, isMaster),
      isMaster ? listLocationScenes(supabase) : [],
    ])
    return { locations, scenes }
  }, 'locations')
  onMount(() => feed.start())

  const panel = new MaterialsPanel(
    untrack(() => guard),
    feed.reload,
  )
  // The scene editor sends the master here for a new location or for one it knows
  let locationRequest = untrack(() => (isMaster ? editorPlace.takeLocationRequest() : null))
  $effect(() => {
    if (!feed.data || !locationRequest) return
    const request = locationRequest
    locationRequest = null
    untrack(() => {
      if (request === 'new') panel.add()
      else if (locations.some((location) => location.id === request.id)) panel.edit(request.id)
    })
  })
  const locations = $derived(feed.data?.locations ?? [])
  const scenes = $derived(feed.data?.scenes ?? [])
  const current = $derived(locations.find((location) => location.id === panel.id))

  // The open choice of players: under the header or in the list
  let picker = $state.raw<{ kind: 'view' | 'row'; id: string } | null>(null)
  // Another location or the form takes the place of the one the choice was about
  $effect(() => {
    void panel.openings
    picker = null
  })
  const closePicker = () => (picker = null)

  function togglePicker(kind: 'view' | 'row', id: string) {
    if (panel.isSaving(id)) return
    picker = picker?.kind === kind && picker.id === id ? null : { kind, id }
  }

  // Without the removed players: the server refuses them and keeps their access itself
  function saveReaders({ id }: MaterialLocation, chosen: ProfileId[]) {
    closePicker()
    void panel.apply(id, () => setLocationReaders(supabase, id, chosen.length ? toPlayerList(chosen, null) : []))
  }

  const images = $derived<ViewerImage[]>(
    current
      ? [
          ...current.maps.map((map) => ({
            key: map.id,
            url: panel.zoomed ? assets.url('location-maps', map.storage_path) : null,
            caption: map.label,
          })),
          ...current.photos.map((photo, index) => ({
            key: photo.id,
            url: panel.zoomed ? assets.url('location-photos', photo.storage_path) : null,
            caption: photo.caption || `фото ${index + 1}`,
          })),
        ]
      : [],
  )
  const viewerOpen = $derived(panel.zoomed !== null && images.some((image) => image.key === panel.zoomed))

  $effect(() => {
    if (panel.zoomed !== null && !viewerOpen) panel.zoomed = null
  })

  // What players see of the open location, or will see once it is opened
  const accessText = $derived.by(() => {
    if (!current) return undefined
    const { maps, photos } = current
    const isOpen = isLocationOpen(current)
    if (!maps.length && !photos.length) {
      return isOpen ? 'Игроки видят название и описание' : 'Когда откроешь, игроки увидят название и описание'
    }
    const countOpen = (items: { is_open_to_players: boolean }[]) =>
      items.filter((item) => item.is_open_to_players).length
    if (countOpen(maps) || countOpen(photos)) {
      const counts = [
        ...(maps.length ? [`${countLabel(countOpen(maps), ['карту', 'карты', 'карт'])} из ${maps.length}`] : []),
        ...(photos.length ? [`${countOpen(photos)} фото из ${photos.length}`] : []),
      ].join(' и ')
      return isOpen ? `Игроки видят ${counts}` : `Когда откроешь, игроки увидят ${counts}`
    }
    const hidden = [...(maps.length ? ['карты'] : []), ...(photos.length ? ['фото'] : [])].join(' и ')
    return isOpen
      ? `${hidden[0].toUpperCase()}${hidden.slice(1)} игроки не видят`
      : `Когда откроешь, ${hidden} останутся скрыты`
  })

  // A photo shows the place better than its plan
  function coverUrl({ photos, maps }: MaterialLocation) {
    return photos.length
      ? assets.url('location-photos', photos[0].storage_path)
      : assets.url('location-maps', maps[0]?.storage_path)
  }
</script>

{#snippet readersPicker(location: MaterialLocation, inline: boolean)}
  <MaterialsRecipients
    title="Кто знает локацию"
    {inline}
    initial={activeIn(location.readers)}
    submitLabel={() => 'Сохранить доступ'}
    onsubmit={(ids) => saveReaders(location, ids)}
    onclose={closePicker}
  />
{/snippet}

<MaterialsBrowser
  {isMaster}
  {panel}
  items={locations.map((location) => ({
    id: location.id,
    title: location.title,
    url: coverUrl(location),
    isOpen: isLocationOpen(location),
    tags: isMaster && location.readers && isLocationOpen(location) ? [describeLocationReaders(location)] : [],
    eye: {
      label: 'Кому открыть',
      title: `${describeLocationReaders(location)}. Нажми, чтобы выбрать, кому открыть`,
      busy: panel.isSaving(location.id),
    },
  }))}
  loaded={feed.data !== null}
  failed={feed.failed}
  texts={{
    loading: 'Загружаем локации…',
    error: 'Локации не загрузились',
    empty: isMaster ? 'Локаций пока нет' : 'Здесь появятся места, которые откроет мастер',
    emptyHint:
      isMaster && !isWindowTooSmall() ? 'Добавь первую. Игроки не увидят её, пока ты её не откроешь.' : undefined,
    add: 'Добавить локацию',
    list: 'Все локации',
  }}
  emptyIcon="place"
  {accessText}
  onpick={(id) => togglePicker('row', id)}
  onretry={feed.retry}
  {tabs}
>
  {#snippet row(item)}
    {@const location = picker?.kind === 'row' && picker.id === item.id && locations.find(({ id }) => id === item.id)}
    {#if location}{@render readersPicker(location, true)}{/if}
  {/snippet}
  {#snippet tools()}
    {#if isMaster && current}
      {@const isOpen = isLocationOpen(current)}
      <MaterialsTool
        icon={isOpen ? 'eye' : 'eye-off'}
        label="Кому открыть"
        lit={isOpen}
        title={describeLocationReaders(current)}
        text={accessText}
        hint="Нажми, чтобы выбрать, кому открыть"
        busy={panel.isSaving(current.id)}
        expanded={picker?.kind === 'view'}
        testId="materials-access"
        onpress={() => togglePicker('view', current.id)}
      />
      {#if picker?.kind === 'view'}{@render readersPicker(current, false)}{/if}
    {/if}
  {/snippet}
  {#snippet view()}
    {#if current}<MaterialsLocationView
        location={current}
        {isMaster}
        {assets}
        {panel}
        scenes={scenes.filter((scene) => scene.location_id === current.id)}
      />{/if}
  {/snippet}
  {#snippet form()}
    <MaterialsLocationForm
      initial={current}
      location={current}
      {scenes}
      {guard}
      {assets}
      oncreated={(id) => {
        panel.id = id
        editorPlace.locationCreated(id)
      }}
      reload={feed.reload}
      onzoom={(key) => (panel.zoomed = key)}
      onclose={panel.finish}
    />
  {/snippet}
</MaterialsBrowser>

{#if viewerOpen && panel.zoomed !== null && current}
  <MaterialsImageViewer
    title={current.title}
    {images}
    bind:current={panel.zoomed}
    onclose={() => (panel.zoomed = null)}
  />
{/if}
