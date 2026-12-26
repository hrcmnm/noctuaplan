<script lang="ts">
  import type { DialogRequest } from '../lib/app.svelte'

  let { request }: { request: DialogRequest } = $props()

  let element = $state<HTMLDialogElement>()
  // svelte-ignore state_referenced_locally
  let text = $state(request.input ?? '')

  $effect(() => {
    element?.showModal()
    element?.querySelector('input')?.select()
  })

  function finish(value: string | null) {
    element?.close()
    request.resolve(value)
  }
</script>

<dialog bind:this={element} oncancel={(e) => (e.preventDefault(), finish(null))}>
  <form onsubmit={(e) => (e.preventDefault(), finish(text))}>
    <h2>{request.title}</h2>
    {#if request.message}<p>{request.message}</p>{/if}
    {#if request.input !== undefined}<input bind:value={text} maxlength="120" aria-label={request.title} />{/if}
    <div class="actions">
      <button type="button" onclick={() => finish(null)}>Cancel</button>
      <!-- svelte-ignore a11y_autofocus -->
      <button type="submit" class={request.danger ? 'danger' : 'primary'} autofocus={request.input === undefined}>{request.confirmLabel}</button>
    </div>
  </form>
</dialog>

<style>
  p { white-space: pre-line; color: var(--muted); }
  input { width: 100%; }
</style>
