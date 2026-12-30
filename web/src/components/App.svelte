<script lang="ts">
  import { onMount } from 'svelte'
  import { app } from '../lib/app.svelte'
  import Dialog from './Dialog.svelte'
  import NotesDrawer from './NotesDrawer.svelte'
  import PluginWindow from './PluginWindow.svelte'
  import SettingsModal from './SettingsModal.svelte'
  import Sidebar from './Sidebar.svelte'
  import Toolbar from './Toolbar.svelte'
  import Workspace from './Workspace.svelte'

  onMount(() => void app.start())

  /** Undo and redo work everywhere except inside text fields, which keep their own. */
  function keydown(e: KeyboardEvent) {
    if (!(e.ctrlKey || e.metaKey) || app.dialog || app.settingsOpen || app.activePlugin) return
    if ((e.target as HTMLElement).closest('input:not([type=checkbox]):not([type=range]), textarea')) return
    const key = e.key.toLowerCase()
    if (key === 'z' && !e.shiftKey) app.undo()
    else if (key === 'y' || (key === 'z' && e.shiftKey)) app.redo()
    else return
    e.preventDefault()
  }
</script>

<svelte:window onkeydown={keydown} />

<Sidebar />
<main>
  {#if app.doc}
    <Toolbar />
    {#if app.conflict}
      <div class="banner" role="alert">
        <span>{app.conflict}</span>
        <button onclick={() => app.discardAndReload()}>Discard my edits and reload</button>
        <button class="primary" onclick={() => app.saveAsCopy()}>Save mine as a copy</button>
      </div>
    {/if}
    {#if app.schedule!.ignored.length}
      <div class="banner" role="alert">
        Circular dependencies in this file are ignored: {app.schedule!.ignored.map((l) => l.path.join(' → ')).join('; ')}
      </div>
    {/if}
    <Workspace />
  {:else if app.loadError}
    <div class="message">
      <h2>{app.slug}.yaml cannot be opened</h2>
      <pre>{app.loadError}</pre>
      <p>The file has not been modified. Fix it on disk and it reloads automatically.</p>
    </div>
  {:else}
    <div class="message"><p>No project is open. Create or import one from the sidebar.</p></div>
  {/if}
</main>

{#if app.notesFor && app.doc}
  {#key app.notesFor}<NotesDrawer id={app.notesFor} />{/key}
{/if}
{#if app.settingsOpen && app.doc}<SettingsModal />{/if}
{#if app.activePlugin && app.doc}<PluginWindow plugin={app.activePlugin} />{/if}
{#if app.dialog}
  {#key app.dialog}<Dialog request={app.dialog} />{/key}
{/if}

<div class="toasts" aria-live="polite">
  {#each app.toasts as toast (toast.id)}
    <div class="toast" class:error={toast.error}>{toast.text}</div>
  {/each}
</div>

<style>
  main { flex: 1; min-width: 0; display: flex; flex-direction: column; }
  .banner { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 8px 12px; background: var(--banner-bg); color: var(--banner-fg); border-bottom: 1px solid var(--banner-line); }
  .message { margin: auto; padding: 24px; max-width: 640px; text-align: center; color: var(--muted); }
  pre { text-align: left; white-space: pre-wrap; background: var(--panel); border: 1px solid var(--line); border-radius: 6px; padding: 12px; }
  .toasts { position: fixed; bottom: 24px; left: 50%; transform: translateX(-50%); z-index: 40; display: flex; flex-direction: column; gap: 6px; align-items: center; pointer-events: none; }
  .toast { background: var(--toast-bg); color: white; border: 1px solid var(--border-strong); padding: 8px 14px; border-radius: 8px; box-shadow: var(--shadow); max-width: 70vw; }
  .toast.error { background: var(--toast-error-bg); border-color: var(--toast-error-bg); }
</style>
