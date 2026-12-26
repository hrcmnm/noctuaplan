<script lang="ts">
  import { onMount } from 'svelte'
  import type { Column } from '../lib/columns'

  export type Exit = 'down' | 'right' | 'left' | 'stay' | 'blur'

  let { column, value, typed, list, oncommit, oncancel }: {
    column: Column
    value: string
    typed?: string
    list?: string
    oncommit: (value: string, exit: Exit) => void
    oncancel: () => void
  } = $props()

  // The editor keeps its own copy: it is recreated for every edit.
  // svelte-ignore state_referenced_locally
  let text = $state(typed !== undefined && column.editor !== 'date' && column.editor !== 'select' ? typed : value)
  let field = $state<HTMLInputElement | HTMLSelectElement>()
  let done = false

  onMount(() => {
    field?.focus()
    if (field instanceof HTMLInputElement && typed === undefined) field.select()
  })

  function commit(exit: Exit) {
    if (done) return
    done = true
    oncommit(text, exit)
  }

  function keydown(e: KeyboardEvent) {
    e.stopPropagation()
    if (e.key === 'Escape') {
      done = true
      oncancel()
    } else if (e.key === 'Enter') commit('down')
    else if (e.key === 'Tab') commit(e.shiftKey ? 'left' : 'right')
    else return
    e.preventDefault()
  }

  function focusout(e: FocusEvent) {
    if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null)) commit('blur')
  }
</script>

<div class="editor" onfocusout={focusout} role="presentation">
  {#if column.editor === 'select'}
    <select bind:this={field} bind:value={text} onkeydown={keydown} onchange={() => commit('stay')}>
      {#each column.options ?? [] as option (option.value)}
        <option value={option.value}>{option.label}</option>
      {/each}
    </select>
  {:else if column.editor === 'date'}
    <input bind:this={field} bind:value={text} type="date" min="1990-01-01" max="2200-12-31" onkeydown={keydown} />
  {:else}
    <input bind:this={field} bind:value={text} {list} inputmode={column.editor === 'number' || column.editor === 'percent' ? 'decimal' : 'text'} aria-label={column.title} onkeydown={keydown} />
    {#if column.editor === 'percent'}
      <div class="slider">
        <input type="range" min="0" max="100" step="5" value={Number(text) || 0} oninput={(e) => (text = e.currentTarget.value)} aria-label="% complete slider" />
      </div>
    {/if}
  {/if}
</div>

<style>
  .editor { position: absolute; inset: 0; z-index: 3; }
  input:not([type='range']), select { width: 100%; height: 100%; border: 1.5px solid var(--border-focus); border-radius: 0; padding: 0 6px; background: var(--bg-control); }
  .slider { position: absolute; top: 100%; right: 0; width: 160px; padding: 4px 8px; background: var(--bg-elevated); border: 1px solid var(--line); box-shadow: var(--shadow); }
  .slider input { width: 100%; }
</style>
