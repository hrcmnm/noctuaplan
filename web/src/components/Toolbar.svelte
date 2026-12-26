<script lang="ts">
  import { app, type ViewMode } from '../lib/app.svelte'
  import { cycleThemeMode, themeMode, type ThemeMode } from '../lib/theme'
  import type { Zoom } from '../lib/timeline'
  import Icon from './Icon.svelte'

  const views: [ViewMode, string][] = [['split', 'Split View'], ['grid', 'Grid Only'], ['gantt', 'Gantt Only']]
  const zooms: [Zoom, string][] = [['day', 'Days'], ['week', 'Weeks'], ['month', 'Months']]

  let menu = $state<'columns' | 'export' | 'help' | null>(null)
  let theme = $state<ThemeMode>(themeMode())

  const toggle = (name: typeof menu) => (menu = menu === name ? null : name)
  const themeIcons: Record<ThemeMode, 'sun' | 'moon' | 'monitor'> = { light: 'sun', dark: 'moon', system: 'monitor' }
  const switchTheme = () => (theme = cycleThemeMode())
  const save = () => app.savePrefs()
  const status = $derived(app.conflict ? 'Not saved' : app.saveFailed ? 'Save failed' : app.dirty ? 'Saving…' : 'Saved')
</script>

<svelte:window onpointerdown={(e) => !(e.target as HTMLElement).closest('.menu') && (menu = null)} />

<div class="toolbar" role="toolbar" aria-label="Project tools">
  <button onclick={() => app.insert()} title="Insert a row below (Insert or Ctrl+Enter)"><Icon name="plus" /> Add task</button>
  <button class="icon" onclick={() => app.outdent()} title="Outdent (Shift+Tab)" aria-label="Outdent"><Icon name="outdent" /></button>
  <button class="icon" onclick={() => app.indent()} title="Indent (Tab)" aria-label="Indent"><Icon name="indent" /></button>
  <button class="icon" onclick={() => app.removeSelected()} title="Delete selected rows (Delete)" aria-label="Delete selected rows"><Icon name="trash" /></button>
  <span class="gap"></span>
  <button class="icon" disabled={!app.canUndo} onclick={() => app.undo()} title="Undo (Ctrl+Z)" aria-label="Undo"><Icon name="undo" /></button>
  <button class="icon" disabled={!app.canRedo} onclick={() => app.redo()} title="Redo (Ctrl+Y)" aria-label="Redo"><Icon name="redo" /></button>
  <span class="gap"></span>
  <button class="icon" onclick={() => app.expandAll()} title="Expand All" aria-label="Expand All"><Icon name="expand" /></button>
  <button class="icon" onclick={() => app.collapseAll()} title="Collapse All" aria-label="Collapse All"><Icon name="collapse" /></button>
  <span class="gap"></span>
  <div class="segmented" role="group" aria-label="View mode">
    {#each views as [value, label] (value)}
      <button class:on={app.prefs.view === value} aria-pressed={app.prefs.view === value} onclick={() => ((app.prefs.view = value), save())}>{label}</button>
    {/each}
  </div>
  <select value={app.prefs.zoom} aria-label="Timeline zoom" onchange={(e) => ((app.prefs.zoom = e.currentTarget.value as Zoom), save())}>
    {#each zooms as [value, label] (value)}<option {value}>{label}</option>{/each}
  </select>
  <label class="check critical">
    <input type="checkbox" bind:checked={app.prefs.critical} onchange={save} /> Highlight Critical Path
  </label>
  <button onclick={() => app.baseline()} title="Store the current dates as the baseline"><Icon name="flag" /> Set baseline</button>
  <span class="grow"></span>
  <input type="search" bind:value={app.search} placeholder="Filter tasks" aria-label="Filter tasks" />
  <select bind:value={app.assignee} aria-label="Filter by assignee">
    <option value="">All assignees</option>
    {#each app.assignees as name (name)}<option value={name}>{name}</option>{/each}
  </select>
  <div class="menu">
    <button onclick={() => toggle('columns')} aria-expanded={menu === 'columns'}><Icon name="columns" /> Columns</button>
    {#if menu === 'columns'}
      <div class="popup">
        {#each app.columns as column (column.key)}
          <label class="check">
            <input type="checkbox" checked={column.visible} disabled={column.key === 'name'}
              onchange={(e) => ((app.prefs.columns.hidden[column.key] = !e.currentTarget.checked), save())} />
            {column.title}
          </label>
        {/each}
        <button onclick={() => ((app.prefs.columns = { order: [], hidden: {}, widths: {} }), save())}>Reset columns</button>
      </div>
    {/if}
  </div>
  <div class="menu">
    <button onclick={() => toggle('export')} aria-expanded={menu === 'export'}><Icon name="download" /> Export</button>
    {#if menu === 'export'}
      <div class="popup">
        {#each ['csv', 'json', 'yaml'] as const as format (format)}
          <button onclick={() => ((menu = null), app.export(format))}>{format.toUpperCase()}</button>
        {/each}
      </div>
    {/if}
  </div>
  <button class="icon" onclick={switchTheme} title="Theme: {theme} (click to cycle light, dark, system)" aria-label="Theme: {theme}"><Icon name={themeIcons[theme]} /></button>
  <button class="icon" onclick={() => (app.settingsOpen = true)} title="Project settings, calendar and custom columns" aria-label="Project settings"><Icon name="settings" /></button>
  <div class="menu">
    <button class="icon" onclick={() => toggle('help')} title="Keyboard shortcuts" aria-label="Keyboard shortcuts"><Icon name="help" /></button>
    {#if menu === 'help'}
      <dl class="popup">
        {#each [['Arrows', 'Move between cells'], ['Enter / double-click', 'Edit cell'], ['Escape', 'Cancel edit'], ['Tab / Shift+Tab', 'Indent / outdent'], ['Insert / Ctrl+Enter', 'New row below'], ['Delete', 'Delete selected rows'], ['Shift / Ctrl + click', 'Select several rows'], ['Drag row number', 'Move rows and subtrees'], ['Space', 'Collapse or expand a summary'], ['Ctrl+Z / Ctrl+Y', 'Undo / redo']] as [keys, what] (keys)}
          <dt>{keys}</dt>
          <dd>{what}</dd>
        {/each}
      </dl>
    {/if}
  </div>
  <span class="status" class:bad={app.conflict || app.saveFailed} role="status">
    {status}
    {#if app.saveFailed}<button onclick={() => app.flush()}>Retry</button>{/if}
  </span>
</div>

<style>
  .toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; padding: 6px 8px; border-bottom: 1px solid var(--line); background: var(--panel); }
  .gap { width: 8px; }
  .grow { flex: 1; }
  .segmented { display: flex; }
  .segmented button { border-radius: 0; margin-left: -1px; }
  .segmented button:first-child { border-radius: 6px 0 0 6px; }
  .segmented button:last-child { border-radius: 0 6px 6px 0; }
  .check { display: flex; align-items: center; gap: 6px; white-space: nowrap; }
  .critical { margin: 0 6px; }
  input[type='search'] { width: 140px; }
  .menu { position: relative; }
  .popup { position: absolute; right: 0; top: calc(100% + 4px); z-index: 30; min-width: 170px; max-height: 70vh; overflow: auto; display: flex; flex-direction: column; gap: 6px; margin: 0; padding: 10px; background: var(--bg-elevated); border: 1px solid var(--line); border-radius: 8px; box-shadow: var(--shadow); }
  dl.popup { display: grid; grid-template-columns: max-content max-content; column-gap: 16px; }
  dt { font-weight: 600; }
  dd { margin: 0; color: var(--muted); }
  .status { min-width: 66px; text-align: right; color: var(--muted); font-size: 12px; }
  .status.bad { color: var(--critical); font-weight: 600; }
</style>
