<script lang="ts">
  import { app } from '../lib/app.svelte'
  import { toDay, toISO, today, WorkCalendar } from '../lib/calendar'
  import { ROW_HEIGHT } from '../lib/layout'
  import type { Computed } from '../lib/schedule'
  import { connector, PX_PER_DAY, type Range, type Zoom } from '../lib/timeline'

  let { range, zoom, scrollLeft, viewport, first, last, focusGrid }: {
    range: Range
    zoom: Zoom
    scrollLeft: number
    viewport: number
    first: number
    last: number
    focusGrid: () => void
  } = $props()

  const ppd = $derived(PX_PER_DAY[zoom])
  const x = (iso: string) => (toDay(iso) - range.origin) * ppd
  const height = $derived(app.rows.length * ROW_HEIGHT)
  const calendar = $derived(new WorkCalendar(app.doc!.project.calendar))
  const rowOf = $derived(new Map(app.rows.map((r, i) => [r.task.id, i])))

  /** Weekends and holidays in view. */
  const nonWorking = $derived.by(() => {
    if (zoom === 'month') return []
    const days: number[] = []
    const from = range.origin + Math.floor(scrollLeft / ppd)
    for (let day = from; day <= from + Math.ceil(viewport / ppd) + 1; day++) if (!calendar.isWorking(day)) days.push(day)
    return days
  })

  interface Drag {
    id: string
    mode: 'move' | 'resize'
    from: number
    dx: number
  }
  let drag = $state<Drag | null>(null)

  /** Left and right ends of what is drawn for a task. */
  function extent(c: Computed): [number, number] {
    if (!c.milestone) return [x(c.start), x(c.end) + ppd]
    const mid = x(c.start) + ppd / 2
    return [mid - 8, mid + 8]
  }

  const links = $derived.by(() => {
    return app.schedule!.links.flatMap((link) => {
      const a = rowOf.get(link.pred)
      const b = rowOf.get(link.succ)
      if (a === undefined || b === undefined || Math.max(a, b) < first || Math.min(a, b) > last) return []
      const p = app.schedule!.tasks.get(link.pred)!
      const s = app.schedule!.tasks.get(link.succ)!
      const from = { x: extent(p)[link.type === 'FS' || link.type === 'FF' ? 1 : 0], y: (a + 0.5) * ROW_HEIGHT }
      const to = { x: extent(s)[link.type === 'FS' || link.type === 'SS' ? 0 : 1], y: (b + 0.5) * ROW_HEIGHT }
      return [{ key: `${link.pred}>${link.succ}`, critical: app.prefs.critical && link.critical, ...connector(link.type, from, to, ROW_HEIGHT) }]
    })
  })

  function pointerdown(e: PointerEvent, id: string, mode: Drag['mode']) {
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    app.select(id, e.shiftKey ? 'range' : e.ctrlKey || e.metaKey ? 'toggle' : 'one')
    focusGrid()
    const c = app.schedule!.tasks.get(id)!
    if (c.summary) return
    drag = { id, mode, from: e.clientX, dx: 0 }
    window.addEventListener('pointermove', pointermove)
    window.addEventListener('pointerup', pointerup, { once: true })
  }

  function pointermove(e: PointerEvent) {
    if (drag) drag.dx = e.clientX - drag.from
  }

  function pointerup() {
    window.removeEventListener('pointermove', pointermove)
    if (!drag) return
    const { id, mode, dx } = drag
    drag = null
    const days = Math.round(dx / ppd)
    if (!days) return
    const c = app.schedule!.tasks.get(id)!
    if (mode === 'move') app.edit(id, 'start', toISO(toDay(c.start) + days))
    else {
      const end = toISO(Math.max(toDay(c.start), toDay(c.end) + days))
      app.edit(id, 'end', end)
    }
  }
</script>

<svg width={range.days * ppd} {height} role="img" aria-label="Gantt chart">
  <defs>
    <pattern id="daygrid" width={ppd} height="4" patternUnits="userSpaceOnUse">
      <line class="grid" x1="0.5" y1="0" x2="0.5" y2="4" />
    </pattern>
  </defs>
  {#each nonWorking as day (day)}
    <rect class="off" x={(day - range.origin) * ppd} y="0" width={ppd} {height} />
  {/each}
  {#if ppd >= 8}
    <rect x="0" y="0" width={range.days * ppd} {height} fill="url(#daygrid)" />
  {/if}

  {#each app.rows.slice(first, last) as { task, c }, i (task.id)}
    <!-- Selecting by keyboard happens in the grid, which holds the same rows. -->
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <rect class="band" class:selected={app.selection.has(task.id)} x="0" y={(first + i) * ROW_HEIGHT} width="100%" height={ROW_HEIGHT - 1}
      onpointerdown={(e) => pointerdown(e, task.id, 'move')} />
  {/each}

  <line class="today" x1={x(today()) + ppd / 2} x2={x(today()) + ppd / 2} y1="0" y2={height} />

  {#each links as link (link.key)}
    <g class="link" class:critical={link.critical}>
      <path d={link.line} fill="none" />
      <path class="head" d={link.head} />
    </g>
  {/each}

  {#each app.rows.slice(first, last) as { task, c }, i (task.id)}
    {@const y = (first + i) * ROW_HEIGHT}
    {@const moving = drag?.id === task.id}
    {@const shift = moving && drag!.mode === 'move' ? Math.round(drag!.dx / ppd) * ppd : 0}
    {@const grow = moving && drag!.mode === 'resize' ? Math.round(drag!.dx / ppd) * ppd : 0}
    {@const [left, right] = extent(c)}
    {@const width = Math.max(ppd, right - left + grow)}
    {#if c.baselineStart && c.baselineEnd}
      <rect class="baseline" x={x(c.baselineStart)} y={y + 22} width={Math.max(3, x(c.baselineEnd) - x(c.baselineStart) + (c.milestone ? 3 : ppd))} height="4" rx="1" />
    {/if}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <g class="bar" class:critical={app.prefs.critical && c.critical} class:summary={c.summary} class:moving
      data-task={task.name} transform="translate({shift} 0)"
      onpointerdown={(e) => pointerdown(e, task.id, 'move')} ondblclick={() => (app.notesFor = task.id)}>
      <title>{c.wbs} {task.name}
{c.start} to {c.end} · {c.duration}d · {c.percent}% · float {c.float}d</title>
      {#if c.milestone}
        <path class="milestone" d="M{left + 8},{y + 7}l8,8l-8,8l-8,-8z" />
      {:else if c.summary}
        <path class="sum" d="M{left},{y + 8}H{right}V{y + 19}l-5,-5H{left + 5}l-5,5z" />
        <rect class="sumdone" x={left} y={y + 8} width={((right - left) * c.percent) / 100} height="3" />
      {:else}
        <rect class="task {task.status}" x={left} y={y + 6} {width} height="15" rx="3" />
        <rect class="done {task.status}" x={left} y={y + 6} width={(width * c.percent) / 100} height="15" rx="3" />
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <rect class="grip" x={left + width - 6} y={y + 6} width="8" height="15" onpointerdown={(e) => pointerdown(e, task.id, 'resize')} />
      {/if}
      <text x={(c.milestone ? right : left + (c.summary ? right - left : width)) + 6} y={y + 18}>{task.name}{task.assignee && !c.summary ? ` · ${task.assignee}` : ''}</text>
    </g>
  {/each}
</svg>

<style>
  svg { display: block; user-select: none; touch-action: none; }
  .grid { stroke: var(--grid-line); stroke-width: 1; }
  .off { fill: var(--offday); }
  .band { fill: transparent; stroke: none; }
  .band.selected { fill: var(--selected); opacity: 0.6; }
  .today { stroke: var(--accent); stroke-width: 1.5; stroke-dasharray: 4 3; pointer-events: none; }
  .link path { stroke: var(--link); stroke-width: 1.3; pointer-events: none; }
  .link .head { fill: var(--link); stroke: none; }
  .link.critical path { stroke: var(--critical); stroke-width: 2; }
  .link.critical .head { fill: var(--critical); stroke: none; }
  .bar { cursor: grab; }
  .bar.summary { cursor: default; }
  .bar.moving { cursor: grabbing; opacity: 0.75; }
  .task { fill: var(--bar-task); }
  .done { fill: var(--bar-done); }
  .task.complete { fill: var(--bar-task-complete); }
  .done.complete { fill: var(--bar-done-complete); }
  .task.blocked { fill: var(--bar-task-blocked); }
  .done.blocked { fill: var(--bar-done-blocked); }
  .task.in_review { fill: var(--bar-task-review); }
  .done.in_review { fill: var(--bar-done-review); }
  .grip { fill: transparent; cursor: ew-resize; }
  .sum { fill: var(--summary); }
  .sumdone { fill: var(--bar-sumdone); }
  .milestone { fill: var(--milestone); }
  .baseline { fill: var(--baseline); pointer-events: none; }
  .critical .task, .critical .milestone, .critical .sum { stroke: var(--critical); stroke-width: 2.5; }
  text { font-size: 11px; fill: var(--muted); pointer-events: none; }
</style>
