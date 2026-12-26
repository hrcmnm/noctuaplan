<script lang="ts">
  import { onDestroy, untrack } from 'svelte'
  import { app } from '../lib/app.svelte'
  import { renderMarkdown } from '../lib/markdown'
  import Icon from './Icon.svelte'

  let { id }: { id: string } = $props()

  const task = $derived(app.doc?.tasks.find((t) => t.id === id))
  let text = $state('')
  let stored = ''
  let preview = $state(false)

  // Follow undo, redo and reloads of the file.
  $effect(() => {
    const next = task?.notes ?? ''
    untrack(() => {
      if (next !== stored) stored = text = next
    })
  })

  function commit() {
    if (text !== stored && task) {
      stored = text
      app.edit(id, 'notes', text)
    }
  }

  function close() {
    commit()
    app.notesFor = null
  }

  onDestroy(commit)
</script>

{#if task}
  <aside aria-label="Task notes">
    <header>
      <div>
        <small>{app.schedule!.tasks.get(id)!.wbs} · Notes</small>
        <h2>{task.name}</h2>
      </div>
      <button class="icon" aria-label="Close notes" onclick={close}><Icon name="close" /></button>
    </header>
    <div class="tabs">
      <button class:on={!preview} onclick={() => (preview = false)}>Write</button>
      <button class:on={preview} onclick={() => (commit(), (preview = true))}>Preview</button>
    </div>
    {#if preview}
      <!-- Sanitized by DOMPurify; the CSP blocks remote content. -->
      <div class="markdown">{@html renderMarkdown(text || '*No notes yet.*')}</div>
    {:else}
      <textarea bind:value={text} onblur={commit} onkeydown={(e) => e.key === 'Escape' && close()} placeholder="Markdown is supported." aria-label="Notes in Markdown"></textarea>
    {/if}
  </aside>
{/if}

<style>
  aside { position: fixed; top: 0; right: 0; bottom: 0; width: min(460px, 100vw); z-index: 20; display: flex; flex-direction: column; gap: 10px; padding: 16px; background: var(--bg-elevated); border-left: 1px solid var(--line); box-shadow: var(--shadow); }
  header { display: flex; justify-content: space-between; align-items: start; gap: 8px; }
  h2 { margin: 2px 0 0; font-size: 16px; }
  small { color: var(--muted); }
  .tabs { display: flex; gap: 4px; }
  textarea { flex: 1; resize: none; font: 13px/1.5 ui-monospace, monospace; padding: 10px; }
  .markdown { flex: 1; overflow: auto; line-height: 1.55; }
</style>
