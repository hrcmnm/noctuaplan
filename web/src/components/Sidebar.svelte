<script lang="ts">
  import { app } from '../lib/app.svelte'
  import Icon from './Icon.svelte'

  let file = $state<HTMLInputElement>()

  async function picked() {
    const chosen = file?.files?.[0]
    if (chosen) await app.importFile(chosen)
    if (file) file.value = ''
  }

  function toggle() {
    app.prefs.sidebar = !app.prefs.sidebar
    app.savePrefs()
  }
</script>

<nav class:closed={!app.prefs.sidebar} aria-label="Projects">
  <header>
    {#if app.prefs.sidebar}<span class="brand"><img src="/logo.svg" alt="" width="22" height="22" /><strong>NoctuaPlan</strong></span>{/if}
    <button class="icon" onclick={toggle} aria-label="Toggle project list" title="Toggle project list"><Icon name="sidebar" /></button>
  </header>
  {#if app.prefs.sidebar}
    <ul>
      {#each app.projects as project (project.slug)}
        <li class:current={project.slug === app.slug}>
          <button class="project" onclick={() => app.open(project.slug)} title={project.error ?? `${project.slug}.yaml`} aria-current={project.slug === app.slug}>
            {#if project.error}<Icon name="warning" />{/if}
            <span>{project.name}</span>
          </button>
          {#if project.slug === app.slug}
            <div class="actions">
              <button class="icon" onclick={() => app.rename()} disabled={!app.doc} title="Rename" aria-label="Rename project"><Icon name="pencil" size={14} /></button>
              <button class="icon" onclick={() => app.duplicate()} disabled={!app.doc} title="Duplicate" aria-label="Duplicate project"><Icon name="copy" size={14} /></button>
              <button class="icon" onclick={() => app.deleteProject()} title="Delete" aria-label="Delete project"><Icon name="trash" size={14} /></button>
            </div>
          {/if}
        </li>
      {/each}
    </ul>
    <footer>
      <button onclick={() => app.newProject()}><Icon name="plus" /> New project</button>
      <button onclick={() => file?.click()} title="Open a .yaml project file as a new project"><Icon name="upload" /> Import project</button>
      <button onclick={() => app.export()} disabled={!app.doc} title="Export the open project as YAML or HTML"><Icon name="download" /> Export project</button>
      {#if app.pluginList.plugins.length || app.pluginList.errors.length}
        <section class="plugins" aria-label="Plugins">
          <h2>Plugins</h2>
          <div class="plugin-buttons">
            {#each app.pluginList.plugins as plugin (plugin.id)}
              <button onclick={() => (app.activePlugin = plugin)} disabled={!app.doc} title={plugin.description}><Icon name="plug" /> <span>{plugin.name}</span></button>
            {/each}
            {#each app.pluginList.errors as broken (broken.directory)}
              <button disabled title={broken.error}><Icon name="warning" /> <span>{broken.directory}</span></button>
            {/each}
          </div>
        </section>
      {/if}
      <input type="file" accept=".yaml" bind:this={file} onchange={picked} hidden />
    </footer>
  {/if}
</nav>

<style>
  nav { width: 220px; flex: none; display: flex; flex-direction: column; border-right: 1px solid var(--line); background: var(--panel); }
  nav.closed { width: 40px; }
  .brand { display: inline-flex; align-items: center; gap: 8px; }
  header { display: flex; align-items: center; justify-content: space-between; padding: 8px 6px 8px 12px; }
  .closed header { padding: 8px 4px; }
  ul { flex: 1; overflow: auto; list-style: none; margin: 0; padding: 0 6px; }
  li { border-radius: 6px; margin-bottom: 2px; }
  li.current { background: var(--selected); }
  .project { display: flex; gap: 6px; align-items: center; width: 100%; border: 0; background: none; text-align: left; padding: 7px 8px; }
  .project span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .actions { display: flex; justify-content: flex-end; padding: 0 4px 4px; }
  footer { display: flex; flex-direction: column; gap: 6px; padding: 10px; }
  .plugins { border-top: 1px solid var(--line); padding-top: 8px; margin-top: 2px; }
  .plugins h2 { font-size: 0.78rem; color: var(--muted); text-transform: uppercase; letter-spacing: 0.04em; margin: 0 0 6px; }
  .plugin-buttons { display: flex; flex-direction: column; gap: 6px; max-height: 32vh; overflow: auto; }
  .plugin-buttons button { display: flex; align-items: center; gap: 6px; min-width: 0; }
  .plugin-buttons span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
