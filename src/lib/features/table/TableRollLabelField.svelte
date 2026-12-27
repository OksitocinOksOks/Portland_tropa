<script lang="ts">
  import { GAME } from '../../../game/game.ts'
  import { ROLL_LABEL_MAX_LENGTH } from '../../repositories/game-table.ts'
  import SelectField from '../../ui/SelectField.svelte'
  import TextInput from '../../ui/TextInput.svelte'
  import { CUSTOM_LABEL, type RollLabelDraft } from './own-roll.svelte.ts'

  interface Props {
    // The first option: no label yet
    emptyLabel: string
    draft: RollLabelDraft
    disabled?: boolean
  }

  let { emptyLabel, draft, disabled = false }: Props = $props()

  // The field appears after «Своя подпись…»: typing goes on without another click
  function focusOnMount(node: HTMLElement) {
    node.querySelector('input')?.focus()
  }
</script>

<div class="roll-label-field">
  <SelectField
    bind:value={draft.choice}
    {disabled}
    aria-label="На что бросаешь?"
    title="На что бросаешь?"
    data-testid="roll-label-select"
  >
    <option value="">{emptyLabel}</option>
    {#each GAME.rollLabels as label (label)}
      <option value="text:{label}">{label}</option>
    {/each}
    <option value={CUSTOM_LABEL}>Своя подпись…</option>
  </SelectField>
  {#if draft.choice === CUSTOM_LABEL}
    <div use:focusOnMount>
      <TextInput
        bind:value={draft.customText}
        {disabled}
        maxlength={ROLL_LABEL_MAX_LENGTH}
        placeholder="до {ROLL_LABEL_MAX_LENGTH} знаков"
        aria-label="Своя подпись к броску"
        data-testid="roll-label-text"
      />
    </div>
  {/if}
</div>

<style>
  .roll-label-field {
    flex: none;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
</style>
