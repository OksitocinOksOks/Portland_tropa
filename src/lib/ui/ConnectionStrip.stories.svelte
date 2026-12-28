<script module lang="ts">
  import { defineMeta } from '@storybook/svelte'
  import StoryFrame from '../../../.storybook/StoryFrame.svelte'
  import ConnectionStrip from './ConnectionStrip.svelte'

  const { Story } = defineMeta({
    title: 'Компоненты/ConnectionStrip',
    component: ConnectionStrip,
    decorators: [() => ({ Component: StoryFrame })],
    args: { text: 'Читать можно, а сохранить получится, когда связь вернётся.' },
  })
</script>

<Story name="Во всю ширину раздела" />
<Story
  name="В строке"
  args={{
    inline: true,
    text: 'Кубик и заметки работают и отправятся сами. Сцена, карта и телефон заработают, когда связь вернётся.',
  }}
/>
