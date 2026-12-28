<script lang="ts">
  // «Нет связи» over a section that stays open; the layout gives it a place
  import Icon from '../ui/Icon.svelte'

  let { text }: { text: string } = $props()
</script>

<p class="connection-strip" role="status" data-testid="connection-strip">
  <Icon name="alert" /><span>{text}</span>
</p>

<style>
  .connection-strip {
    min-height: 36px;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    margin: 0;
    padding: 6px 16px;
    background: var(--surface-selected), var(--bg);
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--red) 40%, transparent);
    color: var(--text-master);
    font: 400 13px/1.45 var(--font-text);

    :global(.icon) {
      width: 16px;
      height: 16px;
      flex: none;
      color: var(--red-text);
    }
  }
</style>
