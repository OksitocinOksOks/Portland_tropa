<script lang="ts">
  // Asked once for all chosen files, before they are uploaded: the photos of this scene or of its location
  import CheckboxField from '../../ui/CheckboxField.svelte'
  import OverlayDialog from '../../ui/OverlayDialog.svelte'
  import SecondaryButton from '../../ui/SecondaryButton.svelte'
  import StatusMessage from '../../ui/StatusMessage.svelte'
  import type { PhotoSource } from '../../repositories/game-table.ts'
  import type { ProfileId } from '../../repositories/profiles.ts'
  import { outsidersWarning } from './scene-players.ts'

  interface Props {
    count: number
    locationTitle: string
    // Those who know the location but do not play in the scene
    outsiders: ProfileId[]
    onchoose: (source: PhotoSource, showFirst: boolean) => void
    onclose: () => void
  }
  let { count, locationTitle, outsiders, onchoose, onclose }: Props = $props()
  let skipShowing = $state(false)
</script>

<OverlayDialog
  title={count > 1 ? `Куда добавить фото: ${count}` : 'Куда добавить фото'}
  width={480}
  testId="photo-target"
  {onclose}
>
  <div class="photo-target-choice">
    <SecondaryButton wide data-testid="photo-target-scene" onclick={() => onchoose('scene', !skipShowing)}>
      Только для этой сцены
    </SecondaryButton>
    <StatusMessage>Игроки сразу увидят фото в ленте этой сцены.</StatusMessage>
  </div>
  <div class="photo-target-choice">
    <SecondaryButton wide data-testid="photo-target-location" onclick={() => onchoose('location', !skipShowing)}>
      Для локации, будет во всех её сценах
    </SecondaryButton>
    <StatusMessage>
      Останется в локации «{locationTitle}». Игроки сразу увидят фото во всех её сценах.
    </StatusMessage>
    {#if outsiders.length}
      <StatusMessage tone="info" icon="info" data-testid="photo-target-outsiders">
        {outsidersWarning(outsiders)}
      </StatusMessage>
    {/if}
  </div>
  <CheckboxField bind:checked={skipShowing} data-testid="photo-target-skip-showing">Не открывать сразу</CheckboxField>
  <StatusMessage>
    {count > 1 ? 'По умолчанию у всех в сцене откроется первое фото.' : 'По умолчанию фото откроется у всех в сцене.'}
  </StatusMessage>
</OverlayDialog>

<style>
  .photo-target-choice {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
</style>
