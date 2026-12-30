<script lang="ts">
  // The location of a scene: tiles with a cover in a block of a fixed height, which scrolls inside
  import BlockTitle from '../../ui/BlockTitle.svelte'
  import FieldLabel from '../../ui/FieldLabel.svelte'
  import Icon from '../../ui/Icon.svelte'
  import SecondaryButton from '../../ui/SecondaryButton.svelte'
  import type { LocationOption } from './types.ts'

  interface Props {
    // The scene in the form, null while it is not saved
    sceneId: string | null
    locations: LocationOption[]
    locationId: string
    onchoose: (id: string) => void
    oncreate: () => void
    // Covers are downloaded only for the tiles that are in the list now
    onshow: (ids: string[]) => void
  }
  let { sceneId, locations, locationId, onchoose, oncreate, onshow }: Props = $props()

  const PAGE = 12
  let limit = $state(PAGE)
  // The chosen location stands first when the scene opens, and a click does not move it
  let firstId = $state('')
  let clickedId = ''
  let openedScene: string | null | undefined
  let list = $state<HTMLElement>()

  const ordered = $derived([
    ...locations.filter((location) => location.id === firstId),
    ...locations.filter((location) => location.id !== firstId),
  ])
  const shown = $derived(ordered.slice(0, limit))

  $effect.pre(() => {
    // A new scene that has just been saved is still the same scene
    const isSaved = openedScene === null && sceneId !== null && locationId === clickedId
    const isOpened = openedScene !== sceneId && !isSaved
    openedScene = sceneId
    if (isOpened) limit = PAGE
    else if (locationId === clickedId || locationId === firstId) return
    clickedId = locationId
    firstId = locationId
    list?.scrollTo(0, 0)
  })

  $effect(() => onshow(shown.map(({ id }) => id)))

  function choose(id: string) {
    if (id === locationId) return
    clickedId = id
    onchoose(id)
  }
</script>

<section class="scene-editor-block scene-editor-location" aria-labelledby="scene-editor-location-title">
  <div class="scene-editor-location-heading">
    <BlockTitle as="h3" id="scene-editor-location-title">Локация</BlockTitle>
    {#if locations.length}
      <FieldLabel tone={locationId ? undefined : 'info'} data-testid="scene-editor-location-note">
        {#if locationId}<b>{locations.length}</b>{:else}выбери одну{/if}
      </FieldLabel>
    {/if}
    <SecondaryButton data-testid="scene-editor-new-location" data-no-blur-save="true" onclick={oncreate}>
      <Icon name="plus" />Новая локация
    </SecondaryButton>
  </div>
  {#if locations.length}
    <div class="scene-editor-location-list scene-editor-scroll" bind:this={list}>
      <div class="scene-editor-location-tiles" role="radiogroup" aria-labelledby="scene-editor-location-title">
        {#each shown as location (location.id)}
          {@const isSelected = location.id === locationId}
          <button
            class="scene-editor-location-tile"
            class:is-selected={isSelected}
            data-testid="scene-editor-location-option"
            data-location-id={location.id}
            type="button"
            role="radio"
            aria-checked={isSelected}
            title={location.title}
            onclick={() => choose(location.id)}
          >
            {#if location.coverUrl}
              <img src={location.coverUrl} alt="" />
            {:else}
              <span class="scene-editor-location-empty"><Icon name="place" /></span>
            {/if}
            <span class="scene-editor-location-name"><span>{location.title}</span></span>
            <span class="scene-editor-location-tick" aria-hidden="true"><Icon name="check" /></span>
          </button>
        {/each}
      </div>
      {#if shown.length < locations.length}
        <div class="scene-editor-location-more">
          <SecondaryButton data-testid="scene-editor-more-locations" onclick={() => (limit += PAGE)}>
            Загрузить ещё
          </SecondaryButton>
          <FieldLabel as="p">показано {shown.length} из {locations.length}</FieldLabel>
        </div>
      {/if}
    </div>
  {:else}
    <div class="scene-editor-location-none" data-testid="scene-editor-no-locations">
      <Icon name="place" />
      <p>Локаций пока нет. Нажми «Новая локация»: сцена подождёт, пока ты её создашь.</p>
    </div>
  {/if}
</section>

<style>
  /* Its content never makes it higher: the height comes from the neighbour, the rest scrolls */
  .scene-editor-location {
    contain: size;
    min-height: 320px;
    padding-bottom: 0;
  }

  .scene-editor-location-heading {
    flex: none;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 10px;

    :global(.secondary-button) {
      margin-left: auto;
    }
  }

  /* The paddings leave room for the focus outline, which the scroll would cut */
  .scene-editor-location-list {
    flex: 1;
    min-height: 0;
    margin: 0 -10px 0 -4px;
    padding: 4px 10px 16px 4px;
  }

  .scene-editor-location-tiles {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(136px, 1fr));
    gap: 8px;
  }

  .scene-editor-location-tile {
    position: relative;
    aspect-ratio: 3 / 2;
    overflow: hidden;
    padding: 0;
    border: 0;
    background: var(--surface-tile);
    color: var(--text);
    text-align: left;

    img {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      object-fit: cover;
      filter: saturate(0.85);
    }
  }

  .scene-editor-location-tile::after {
    position: absolute;
    inset: 0;
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--cyan) 30%, transparent);
    content: '';
    transition: box-shadow 0.2s;
  }

  .scene-editor-location-tile:focus-visible {
    outline: 2px solid var(--cyan);
    outline-offset: 2px;
  }

  .scene-editor-location-empty {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    padding-bottom: 20px;
    color: var(--text-faint);

    :global(.icon) {
      width: 28px;
      height: 28px;
      stroke-width: 1.5;
    }
  }

  .scene-editor-location-name {
    position: absolute;
    inset: auto 0 0;
    padding: 20px 8px 8px;
    background: linear-gradient(transparent, color-mix(in srgb, var(--bg) 80%, transparent) 45%, var(--bg));
    font: 500 13px/1.25 var(--font-text);

    > span {
      display: -webkit-box;
      overflow: hidden;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: 2;
      line-clamp: 2;
      overflow-wrap: anywhere;
    }
  }

  .scene-editor-location-tick {
    position: absolute;
    top: 8px;
    right: 8px;
    width: 20px;
    height: 20px;
    display: grid;
    place-items: center;
    border-radius: var(--radius-pill);
    background: color-mix(in srgb, var(--bg) 80%, transparent);
    box-shadow: inset 0 0 0 1px var(--text-muted);
    color: transparent;

    :global(.icon) {
      width: 14px;
      height: 14px;
      stroke-width: 3.2;
    }
  }

  .scene-editor-location-tile.is-selected {
    color: var(--text-strong);

    .scene-editor-location-tick {
      background: var(--red);
      box-shadow: 0 0 10px color-mix(in srgb, var(--red-glow) 60%, transparent);
      color: var(--bg);
    }
  }

  .scene-editor-location-tile.is-selected::after {
    box-shadow:
      inset 0 0 0 2px var(--red),
      inset 0 0 18px color-mix(in srgb, var(--red-glow) 35%, transparent);
  }

  .scene-editor-location-more {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    margin-top: 12px;
  }

  .scene-editor-location-none {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding-bottom: 28px;
    color: var(--text-muted);
    text-align: center;

    :global(.icon) {
      width: 32px;
      height: 32px;
      stroke-width: 1.4;
    }

    p {
      max-width: 320px;
      margin: 0;
      font: 400 13px/1.45 var(--font-text);
    }
  }

  @media (hover: hover) {
    .scene-editor-location-tile:hover:not(.is-selected)::after {
      box-shadow: inset 0 0 0 1px var(--cyan);
    }
  }
</style>
