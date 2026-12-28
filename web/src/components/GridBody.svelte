<script lang="ts">
  import { app } from '../lib/app.svelte'
  import { cellText, editValue, type Column } from '../lib/columns'
  import type { DropPosition } from '../lib/tree'
  import { ROW_HEIGHT } from '../lib/layout'
  import CellEditor, { type Exit } from './CellEditor.svelte'
  import Icon from './Icon.svelte'

  let { first, last, focusGrid }: { first: number; last: number; focusGrid: () => void } = $props()

  let drop = $state<{ id: string; position: DropPosition } | null>(null)
  let dragging = false

  const width = $derived(app.shownColumns.reduce((sum, c) => sum + c.width, 0))
  const slice = $derived(app.rows.slice(first, last))

  function click(e: MouseEvent, id: string, column: Column) {
    if ((e.target as HTMLElement).closest('button, .editor')) return
    const how = e.shiftKey ? 'range' : e.ctrlKey || e.metaKey ? 'toggle' : 'one'
    app.select(id, how)
    app.active = { id, key: column.key }
    app.editing = null
    focusGrid()
  }

  function commit(id: string, column: Column, before: string, value: string, exit: Exit) {
    app.editing = null
    if (value !== before) app.edit(id, column.key, value)
    if (exit === 'blur') return
    const ids = app.rows.map((r) => r.task.id)
    if (exit === 'down') {
      const next = ids[ids.indexOf(id) + 1]
      if (next) app.select(next)
    } else if (exit !== 'stay') {
      const keys = app.shownColumns.map((c) => c.key)
      const key = keys[keys.indexOf(column.key) + (exit === 'right' ? 1 : -1)]
      if (key) app.active = { id, key }
    }
    focusGrid()
  }

  function dragstart(e: DragEvent, id: string) {
    if (!app.selection.has(id)) app.select(id)
    dragging = true
    e.dataTransfer!.effectAllowed = 'move'
    e.dataTransfer!.setData('text/plain', id)
    e.dataTransfer!.setDragImage((e.currentTarget as HTMLElement).parentElement!, 20, ROW_HEIGHT / 2)
  }

  function dragover(e: DragEvent, id: string) {
    if (!dragging) return
    e.preventDefault()
    const box = (e.currentTarget as HTMLElement).getBoundingClientRect()
    const at = (e.clientY - box.top) / box.height
    drop = { id, position: at < 0.3 ? 'before' : at > 0.7 ? 'after' : 'inside' }
  }

  function finish(e?: DragEvent) {
    e?.preventDefault()
    if (e && drop) app.move(drop.id, drop.position)
    drop = null
    dragging = false
  }
</script>

<div class="body" role="grid" aria-rowcount={app.rows.length} aria-multiselectable="true" style:width="{width}px">
  {#each slice as { task, c }, i (task.id)}
    <div class="line" role="row" tabindex="-1" aria-selected={app.selection.has(task.id)}
      class:selected={app.selection.has(task.id)} class:summary={c.summary} class:critical={app.prefs.critical && c.critical}
      class:before={drop?.id === task.id && drop.position === 'before'} class:after={drop?.id === task.id && drop.position === 'after'} class:inside={drop?.id === task.id && drop.position === 'inside'}
      style:top="{(first + i) * ROW_HEIGHT}px" style:height="{ROW_HEIGHT}px"
      ondragover={(e) => dragover(e, task.id)} ondrop={finish}>
      {#each app.shownColumns as column (column.key)}
        {@const active = app.active?.id === task.id && app.active.key === column.key}
        {@const text = cellText(column.key, task, c, app.schedule!, app.doc!.project.currency)}
        <!-- Keyboard handling lives on the grid container, which keeps focus. -->
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <div class="cell col-{column.key.replace(':', '-')}" role="gridcell" tabindex="-1" class:active style:width="{column.width}px" style:text-align={column.align}
          data-row={c.row} data-col={column.key} title={column.key === 'name' ? task.name : undefined}
          draggable={column.key === 'row'}
          ondragstart={(e) => dragstart(e, task.id)} ondragend={() => finish()}
          onclick={(e) => click(e, task.id, column)} ondblclick={() => app.startEdit(task.id, column.key)}>
          {#if active && app.editing}
            {@const before = editValue(column.key, task, c, app.schedule!)}
            <CellEditor {column} value={before} typed={app.editing.typed} list={column.key === 'assignee' ? 'assignees' : undefined}
              oncommit={(value, exit) => commit(task.id, column, before, value, exit)}
              oncancel={() => ((app.editing = null), focusGrid())} />
          {/if}
          {#if column.key === 'name'}
            <span class="name" style:padding-left="{c.depth * 18}px">
              {#if c.summary}
                <button class="chevron" aria-label={app.collapsed.has(task.id) ? 'Expand' : 'Collapse'} aria-expanded={!app.collapsed.has(task.id)} onclick={() => (app.toggle(task.id), focusGrid())}>
                  <Icon name={app.collapsed.has(task.id) ? 'right' : 'down'} size={14} />
                </button>
              {:else}
                <span class="chevron">{#if c.milestone}<span class="diamond" title="Milestone"></span>{/if}</span>
              {/if}
              <span class="ellipsis">{text}</span>
            </span>
          {:else if column.key === 'status'}
            <span class="pill {task.status}">{text}</span>
          {:else if column.editor === 'checkbox'}
            {#key text}
              <input type="checkbox" tabindex="-1" checked={text === 'true'} aria-label={column.title} onclick={(e) => (e.preventDefault(), e.stopPropagation(), app.startEdit(task.id, column.key))} />
            {/key}
          {:else if column.key === 'notes'}
            <button class="notes" class:has={!!task.notes} aria-label="Open notes" onclick={() => (app.notesFor = task.id)}><Icon name="note" size={14} /></button>
          {:else}
            <span class="ellipsis">{text}</span>
          {/if}
        </div>
      {/each}
    </div>
  {/each}
</div>

<datalist id="assignees">
  {#each app.assignees as name (name)}<option value={name}></option>{/each}
</datalist>

<style>
  .body { position: relative; height: 100%; }
  .line { position: absolute; left: 0; display: flex; border-bottom: 1px solid var(--line-soft); }
  .line:hover { background: var(--bg-row-hover); }
  .line.selected, .line.selected:hover { background: var(--bg-row-selected); box-shadow: inset 2px 0 0 var(--selected-edge); }
  .line.summary { font-weight: 650; }
  .line.critical .col-wbs, .line.critical .col-row { color: var(--critical); font-weight: 700; }
  .line.before { box-shadow: inset 0 2px var(--accent); }
  .line.after { box-shadow: inset 0 -2px var(--accent); }
  .line.inside { outline: 2px dashed var(--accent); outline-offset: -2px; }
  .cell { position: relative; flex: none; display: flex; align-items: center; min-width: 0; padding: 0 8px; border-right: 1px solid var(--line-soft); white-space: nowrap; cursor: default; }
  .cell[style*='text-align: right'] { justify-content: flex-end; }
  .cell[style*='text-align: center'] { justify-content: center; }
  .col-row { color: var(--text-muted); cursor: grab; }
  .cell.active { box-shadow: inset 0 0 0 1.5px var(--border-focus); }
  .name { display: flex; align-items: center; gap: 4px; min-width: 0; width: 100%; }
  .chevron { flex: none; width: 16px; height: 16px; display: grid; place-items: center; padding: 0; border: 0; background: none; }
  .ellipsis { overflow: hidden; text-overflow: ellipsis; }
  .diamond { width: 8px; height: 8px; background: var(--milestone); transform: rotate(45deg); }
  .pill { padding: 1px 8px; border-radius: 10px; font-size: 11px; font-weight: 600; }
  .not_started { background: var(--line); color: var(--text); }
  .in_progress { background: var(--pill-progress-bg); color: var(--pill-progress-fg); }
  .blocked { background: var(--pill-blocked-bg); color: var(--pill-blocked-fg); }
  .in_review { background: var(--pill-review-bg); color: var(--pill-review-fg); }
  .complete { background: var(--pill-complete-bg); color: var(--pill-complete-fg); }
  .notes { border: 0; background: none; padding: 2px; color: var(--muted); opacity: 0.35; }
  .notes.has { opacity: 1; color: var(--accent); }
</style>
