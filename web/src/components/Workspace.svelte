<script lang="ts">
  import { tick, untrack } from 'svelte'
  import { app } from '../lib/app.svelte'
  import { toDay, today } from '../lib/calendar'
  import { ROW_HEIGHT, SPLITTER_WIDTH } from '../lib/layout'
  import { clampZoom, timelineRange } from '../lib/timeline'
  import GanttBody from './GanttBody.svelte'
  import GanttHeader from './GanttHeader.svelte'
  import GridBody from './GridBody.svelte'
  import GridHeader from './GridHeader.svelte'

  const OVERSCAN = 8

  let width = $state(0)
  let viewHeight = $state(0)
  let innerWidth = $state(0)
  let outerWidth = $state(0)
  let scrollTop = $state(0)
  let gridX = $state(0)
  let ganttX = $state(0)

  let scroller = $state<HTMLDivElement>()
  let gridHead = $state<HTMLDivElement>()
  let gridPane = $state<HTMLDivElement>()
  let gridBar = $state<HTMLDivElement>()
  let ganttHead = $state<HTMLDivElement>()
  let ganttPane = $state<HTMLDivElement>()
  let ganttBar = $state<HTMLDivElement>()

  const view = $derived(app.prefs.view)
  const scrollbar = $derived(Math.max(0, outerWidth - innerWidth))
  const gridWidth = $derived(view === 'gantt' ? 0 : view === 'grid' ? innerWidth : Math.max(120, Math.min(app.prefs.split || Math.min(760, width * 0.55), width - 160)))
  const ganttWidth = $derived(view === 'grid' ? 0 : Math.max(0, innerWidth - gridWidth - (view === 'split' ? SPLITTER_WIDTH : 0)))
  const contentWidth = $derived(app.shownColumns.reduce((sum, c) => sum + c.width, 0))
  const range = $derived(timelineRange(app.schedule!.start, app.schedule!.end, app.prefs.pxPerDay, ganttWidth))
  const timelineWidth = $derived(range.days * app.prefs.pxPerDay)

  const first = $derived(Math.max(0, Math.min(Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN, app.rows.length - 1)))
  const last = $derived(Math.ceil((scrollTop + viewHeight) / ROW_HEIGHT) + OVERSCAN)

  // Horizontal position is owned by the scrollbar under each pane.
  $effect(() => {
    for (const el of [gridHead, gridPane]) if (el) el.scrollLeft = gridX
  })
  $effect(() => {
    for (const el of [ganttHead, ganttPane]) if (el) el.scrollLeft = ganttX
  })

  /** A pane scrolled by itself (focus, drag selection): move its scrollbar too. */
  const follow = (pane: HTMLElement, bar: HTMLElement | undefined) => {
    if (bar && Math.abs(bar.scrollLeft - pane.scrollLeft) > 1) bar.scrollLeft = pane.scrollLeft
  }

  function wheel(node: HTMLElement) {
    const listener = (e: WheelEvent) => {
      if (e.ctrlKey) return
      const dx = e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX
      if (Math.abs(dx) <= Math.abs(e.shiftKey ? 0 : e.deltaY)) return
      const bar = (e.target as HTMLElement).closest('.gantt') ? ganttBar : gridBar
      if (!bar) return
      bar.scrollLeft += dx
      e.preventDefault()
    }
    node.addEventListener('wheel', listener, { passive: false })
    return () => node.removeEventListener('wheel', listener)
  }

  let zoomAnchor: number | null = null

  function ganttZoom(node: HTMLElement) {
    const listener = (e: WheelEvent) => {
      if (!e.ctrlKey) return
      e.preventDefault()
      const next = clampZoom(app.prefs.pxPerDay * Math.exp(-e.deltaY * 0.002))
      if (next === app.prefs.pxPerDay) return
      zoomAnchor = e.clientX
      app.setZoom(next)
    }
    node.addEventListener('wheel', listener, { passive: false })
    return () => node.removeEventListener('wheel', listener)
  }

  const focusGrid = () => scroller?.focus({ preventScroll: true })

  // Keep the active cell on screen.
  $effect(() => {
    const active = app.active
    if (!active || !scroller) return
    const row = app.rows.findIndex((r) => r.task.id === active.id)
    if (row < 0) return
    void tick().then(() => {
      if (!scroller) return
      const top = row * ROW_HEIGHT
      if (top < scroller.scrollTop) scroller.scrollTop = top
      else if (top + ROW_HEIGHT > scroller.scrollTop + scroller.clientHeight) scroller.scrollTop = top + ROW_HEIGHT - scroller.clientHeight
      if (!gridBar) return
      let left = 0
      for (const c of app.shownColumns) {
        if (c.key === active.key) {
          if (left < gridBar.scrollLeft) gridBar.scrollLeft = left
          else if (left + c.width > gridBar.scrollLeft + gridBar.clientWidth) gridBar.scrollLeft = Math.min(left, left + c.width - gridBar.clientWidth)
          break
        }
        left += c.width
      }
    })
  })

  // Bring the start of the plan (or today, if later) into view on open.
  let framed = ''
  $effect(() => {
    const key = app.slug ?? ''
    if (!ganttBar || !ganttWidth || framed === key) return
    framed = key
    untrack(() => {
      const { start, end } = app.schedule!
      const now = today()
      const offset = (toDay(now > start && now < end ? now : start) - range.origin) * app.prefs.pxPerDay
      void tick().then(() => ganttBar && (ganttBar.scrollLeft = Math.max(0, offset - ganttWidth / 3)))
    })
  })

  let lastZoom = app.prefs.pxPerDay
  $effect(() => {
    const pxPerDay = app.prefs.pxPerDay
    if (pxPerDay === lastZoom) return
    const oldPxPerDay = lastZoom
    lastZoom = pxPerDay
    if (!ganttPane || !ganttBar || !app.schedule) return
    const rect = ganttPane.getBoundingClientRect()
    const offset = zoomAnchor === null ? ganttPane.clientWidth / 2 : zoomAnchor - rect.left
    const oldRange = timelineRange(app.schedule.start, app.schedule.end, oldPxPerDay, ganttWidth)
    const day = oldRange.origin + (ganttPane.scrollLeft + offset) / oldPxPerDay
    const newRange = timelineRange(app.schedule.start, app.schedule.end, pxPerDay, ganttWidth)
    const left = Math.max(0, (day - newRange.origin) * pxPerDay - offset)
    zoomAnchor = null
    void tick().then(() => {
      if (ganttBar) ganttBar.scrollLeft = left
    })
  })

  /** A scrollbar recreated by a view switch takes up the previous position. */
  const restore = (position: () => number) => (node: HTMLElement) => {
    node.scrollLeft = untrack(position)
  }

  function keydown(e: KeyboardEvent) {
    if (app.editing || app.dialog || e.defaultPrevented) return
    if ((e.target as HTMLElement).closest('input, select, textarea')) return
    const command = e.ctrlKey || e.metaKey
    const rows = app.rows
    const columns = app.shownColumns
    const row = rows.findIndex((r) => r.task.id === app.active?.id)
    const column = columns.findIndex((c) => c.key === app.active?.key)
    const current = columns[column]

    const go = (r: number, c: number) => {
      const target = rows[Math.max(0, Math.min(r, rows.length - 1))]
      if (!target) return
      const key = columns[Math.max(0, Math.min(c, columns.length - 1))].key
      app.active = { id: target.task.id, key }
      if (e.shiftKey && e.key.startsWith('Arrow')) app.select(target.task.id, 'range')
      else app.select(target.task.id)
    }
    const page = Math.max(1, Math.floor(viewHeight / ROW_HEIGHT) - 1)
    const at = row < 0 ? 0 : row
    const col = Math.max(0, column)

    if (e.key === 'Enter' && command) app.insert()
    else if (e.key === 'Insert') app.insert()
    else if (e.key === 'ArrowUp') go(row < 0 ? 0 : row - 1, col)
    else if (e.key === 'ArrowDown') go(row < 0 ? 0 : row + 1, col)
    else if (e.key === 'ArrowLeft') go(at, col - 1)
    else if (e.key === 'ArrowRight') go(at, col + 1)
    else if (e.key === 'PageUp') go(at - page, col)
    else if (e.key === 'PageDown') go(at + page, col)
    else if (e.key === 'Home') go(command ? 0 : at, 0)
    else if (e.key === 'End') go(command ? rows.length - 1 : at, columns.length - 1)
    else if (command && e.key.toLowerCase() === 'a') app.selectAll()
    else if (command || e.altKey) return
    else if (e.key === 'Tab') {
      if (!app.selection.size) return
      if (e.shiftKey) app.outdent()
      else app.indent()
    } else if (e.key === 'Delete' || e.key === 'Backspace') void app.removeSelected()
    else if (e.key === 'Escape') app.selection = new Set(app.active ? [app.active.id] : [])
    else if (row < 0 || !current) return
    else {
      const { task, c } = rows[row]
      const typing = e.key.length === 1 && ['text', 'number', 'percent'].includes(current.editor)
      if (e.key === ' ' && c.summary && current.key === 'name') app.toggle(task.id)
      else if (e.key === 'Enter' || e.key === 'F2' || (e.key === ' ' && current.editor === 'checkbox')) app.startEdit(task.id, current.key)
      // Typing replaces the value, as in a spreadsheet.
      else if (typing) app.startEdit(task.id, current.key, e.key)
      else return
    }
    e.preventDefault()
  }

  function split(e: PointerEvent) {
    e.preventDefault()
    const handle = e.currentTarget as HTMLElement
    const from = e.clientX
    const start = gridWidth
    handle.setPointerCapture(e.pointerId)
    handle.onpointermove = (m) => (app.prefs.split = Math.max(120, Math.min(start + m.clientX - from, width - 160)))
    handle.onlostpointercapture = () => {
      handle.onpointermove = null
      app.savePrefs()
    }
  }
</script>

<div class="workspace" bind:clientWidth={width}>
  <div class="heads" style:padding-right="{scrollbar}px">
    {#if view !== 'gantt'}
      <div class="head" style:width="{gridWidth}px" bind:this={gridHead}>
        <div class="track" style:width="{contentWidth + scrollbar}px"><GridHeader /></div>
      </div>
    {/if}
    {#if view === 'split'}<div class="splitter" style:width="{SPLITTER_WIDTH}px" onpointerdown={split} role="separator" aria-orientation="vertical"></div>{/if}
    {#if view !== 'grid'}
      <div class="head grow" bind:this={ganttHead}>
        <div class="track" style:width="{timelineWidth + scrollbar}px">
          <GanttHeader {range} pxPerDay={app.prefs.pxPerDay} scrollLeft={ganttX} viewport={ganttWidth} />
        </div>
      </div>
    {/if}
  </div>

  <!-- The sheet is one focusable widget that handles its own keys. -->
  <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
  <div class="scroller" role="application" aria-label="Task sheet" tabindex="0" bind:this={scroller} bind:clientHeight={viewHeight}
    bind:clientWidth={innerWidth} bind:offsetWidth={outerWidth} onkeydown={keydown} onscroll={() => (scrollTop = scroller!.scrollTop)} {@attach wheel}>
    <div class="content" style:height="{Math.max(viewHeight, (app.rows.length + 4) * ROW_HEIGHT)}px">
      {#if view !== 'gantt'}
        <div class="pane grid" style:width="{gridWidth}px" bind:this={gridPane} onscroll={() => follow(gridPane!, gridBar)}>
          <GridBody {first} {last} {focusGrid} />
          {#if !app.rows.length}
            <p class="empty">{app.doc!.tasks.length ? 'No task matches the filter.' : 'No tasks yet. Press Insert or use “Add task”.'}</p>
          {/if}
        </div>
      {/if}
      {#if view === 'split'}<div class="splitter" style:width="{SPLITTER_WIDTH}px" onpointerdown={split} role="separator" aria-orientation="vertical"></div>{/if}
      {#if view !== 'grid'}
        <div class="pane gantt" bind:this={ganttPane} onscroll={() => follow(ganttPane!, ganttBar)} {@attach ganttZoom}>
          <GanttBody {range} pxPerDay={app.prefs.pxPerDay} scrollLeft={ganttX} viewport={ganttWidth} {first} {last} {focusGrid} />
        </div>
      {/if}
    </div>
  </div>

  <div class="bars" style:padding-right="{scrollbar}px">
    {#if view !== 'gantt'}
      <div class="bar" style:width="{gridWidth}px" bind:this={gridBar} onscroll={() => (gridX = gridBar!.scrollLeft)} {@attach restore(() => gridX)}>
        <div style:width="{contentWidth}px"></div>
      </div>
    {/if}
    {#if view === 'split'}<div style:width="{SPLITTER_WIDTH}px" style:flex="none"></div>{/if}
    {#if view !== 'grid'}
      <div class="bar grow" bind:this={ganttBar} onscroll={() => (ganttX = ganttBar!.scrollLeft)} {@attach restore(() => ganttX)}>
        <div style:width="{timelineWidth}px"></div>
      </div>
    {/if}
  </div>
</div>

<style>
  .workspace { flex: 1; min-height: 0; min-width: 0; display: flex; flex-direction: column; }
  .heads { display: flex; height: 46px; flex: none; border-bottom: 1px solid var(--line); background: var(--bg-elevated); }
  .head { flex: none; overflow: hidden; }
  .track { height: 100%; }
  .grow { flex: 1; min-width: 0; }
  .scroller { flex: 1; min-height: 0; overflow-y: auto; overflow-x: hidden; outline: none; }
  .content { display: flex; min-height: 100%; }
  .pane { flex: none; overflow: hidden; position: relative; }
  .pane.gantt { flex: 1; min-width: 0; }
  .splitter { flex: none; cursor: col-resize; background: var(--line); touch-action: none; }
  .splitter:hover { background: var(--accent); }
  .bars { display: flex; flex: none; background: var(--panel); }
  .bar { flex: none; overflow-x: scroll; overflow-y: hidden; }
  .bar.grow { flex: 1; }
  .bar div { height: 1px; }
  .empty { position: absolute; top: 24px; left: 16px; color: var(--muted); }
</style>
