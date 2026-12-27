<script lang="ts">
  import type { DialogRequest } from '../lib/app.svelte'

  let { request }: { request: DialogRequest } = $props()

  let element = $state<HTMLDialogElement>()
  // svelte-ignore state_referenced_locally
  let text = $state(request.input ?? '')
  // svelte-ignore state_referenced_locally
  let choice = $state(request.choices?.[0]?.value ?? '')

  $effect(() => {
    element?.showModal()
    element?.querySelector<HTMLInputElement>('input:not([type=radio])')?.select()
  })

  function finish(value: string | null) {
    element?.close()
    request.resolve(value)
  }
</script>

<dialog bind:this={element} oncancel={(e) => (e.preventDefault(), finish(null))}>
  <form onsubmit={(e) => (e.preventDefault(), finish(request.choices ? choice : text))}>
    <h2>{request.title}</h2>
    {#if request.message}<p>{request.message}</p>{/if}
    {#if request.choices}
      <fieldset class="choices">
        {#each request.choices as option (option.value)}
          <label>
            <input type="radio" name="choice" value={option.value} bind:group={choice} />
            <span><strong>{option.label}</strong>{#if option.description}<small>{option.description}</small>{/if}</span>
          </label>
        {/each}
      </fieldset>
    {/if}
    {#if request.input !== undefined}<input bind:value={text} maxlength="120" aria-label={request.title} />{/if}
    <div class="actions">
      <button type="button" onclick={() => finish(null)}>Cancel</button>
      <!-- svelte-ignore a11y_autofocus -->
      <button type="submit" class={request.danger ? 'danger' : 'primary'} autofocus={request.input === undefined && !request.choices}>{request.confirmLabel}</button>
    </div>
  </form>
</dialog>

<style>
  p { white-space: pre-line; color: var(--muted); }
  input { width: 100%; }
  fieldset { margin: 12px 0; padding: 0; border: 0; display: flex; flex-direction: column; gap: 8px; }
  .choices label { display: flex; align-items: start; gap: 8px; padding: 8px 10px; border: 1px solid var(--line); border-radius: 6px; cursor: pointer; }
  .choices label:has(input:checked) { border-color: var(--accent); background: var(--selected); }
  .choices input { width: auto; margin-top: 2px; }
  .choices span { display: flex; flex-direction: column; gap: 2px; }
  .choices small { color: var(--muted); }
</style>
