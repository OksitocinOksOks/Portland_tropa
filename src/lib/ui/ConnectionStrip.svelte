<script lang="ts">
  // «Нет связи» over a section that stays open: what works, what does not and when it will. The parent gives it a place
  import Icon from './Icon.svelte'

  interface Props {
    text: string
    // Among other things in a row, not across the whole section
    inline?: boolean
  }

  let { text, inline = false }: Props = $props()
</script>

<p class="connection-strip" class:is-inline={inline} role="status" data-testid="connection-strip">
  <Icon name="alert" /><span><strong>Нет связи, не обновляй страницу.</strong> {text}</span>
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

    strong {
      color: var(--text-strong);
      font-weight: 500;
    }

    :global(.icon) {
      width: 16px;
      height: 16px;
      flex: none;
      color: var(--red-text);
    }
  }

  .connection-strip.is-inline {
    padding: 2px 10px;
    border-radius: var(--radius-s);
    font-size: 12px;
    line-height: 1.25;
  }
</style>
