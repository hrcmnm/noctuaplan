import { WorkCalendar, toDay, today } from '../lib/calendar'
import { allColumns, cellText, type ColumnPrefs } from '../lib/columns'
import { ROW_HEIGHT } from '../lib/layout'
import type { Schedule } from '../lib/schedule'
import { PX_PER_DAY, zoomPercent, zoomSlider } from '../lib/timeline'
import { STATUSES, STATUS_LABELS, WEEKDAYS, type Doc, type ISODate } from '../lib/types'
import viewerJS from './htmlViewer.js?raw'

export interface HtmlExportOptions {
  generatedAt?: Date
  today?: ISODate
  renderNotes?: (markdown: string) => string
  columnPrefs?: ColumnPrefs
}

type ColumnKind = 'name' | 'status' | 'notes' | 'checkbox' | 'text'

interface ExportColumn {
  key: string
  title: string
  width: number
  align: string | null
  kind: ColumnKind
  visible: boolean
  defaultVisible: boolean
}

interface ExportRow {
  id: string
  parent_id: string | null
  wbs: string
  row: number
  depth: number
  name: string
  status: string
  assignee: string
  duration: number
  start: ISODate
  end: ISODate
  percent: number
  float: number
  critical: boolean
  summary: boolean
  milestone: boolean
  baselineStart: ISODate | null
  baselineEnd: ISODate | null
  cells: Record<string, string>
  hasNotes: boolean
  notesHTML: string | null
}

interface ExportModel {
  columns: ExportColumn[]
  rows: ExportRow[]
  links: { pred: string; succ: string; type: string; critical: boolean }[]
  start: ISODate
  end: ISODate
  today: ISODate
  defaultPxPerDay: number
  rowHeight: number
  workingWeekdays: number[]
  holidayDays: number[]
}

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
const escapeHTML = (value: unknown): string => String(value ?? '').replace(/[&<>"']/g, (ch) => ESCAPES[ch] ?? ch)

const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 })
const formatMoney = (value: number, currency: string) => `${currency}${number.format(value)}`
const formatHours = (value: number) => number.format(value)

const css = `
:root {
  color-scheme: light;
  --bg-canvas: #ffffff; --bg-chrome: #f8fafc; --bg-elevated: #f8fafc; --bg-control: #ffffff; --bg-row-hover: #f1f5f9;
  --border-subtle: #eceff4; --border-strong: #d8dee8; --border-focus: #047857;
  --text: #0f172a; --text-secondary: #64748b; --text-muted: #94a3b8; --accent: #047857;
  --offday: #f1f4f8; --grid-line: #eceff4; --summary: #334155; --milestone: #7c3aed;
  --baseline: #94a3b8; --link: #94a3b8; --critical: #dc143c;
  --bar-task: #a7f3d0; --bar-done: #047857;
  --bar-task-complete: #c7d2fe; --bar-done-complete: #4f46e5;
  --bar-task-blocked: #fca5a5; --bar-done-blocked: #dc2626;
  --bar-task-review: #fcd34d; --bar-done-review: #d97706;
  --bar-sumdone: #10b981;
  --pill-progress-bg: #d1fae5; --pill-progress-fg: #065f46;
  --pill-blocked-bg: #fee2e2; --pill-blocked-fg: #991b1b;
  --pill-review-bg: #fef3c7; --pill-review-fg: #92400e;
  --pill-complete-bg: #e0e7ff; --pill-complete-fg: #3730a3;
  --shadow: 0 8px 28px rgb(15 23 42 / 0.18);
}
:root[data-theme='dark'] {
  color-scheme: dark;
  --bg-canvas: #1e1e1e; --bg-chrome: #181818; --bg-elevated: #252526; --bg-control: #252526; --bg-row-hover: #2a2d2e;
  --border-subtle: #2b2b2b; --border-strong: #3c3c3c; --border-focus: #0078d4;
  --text: #cccccc; --text-secondary: #9d9d9d; --text-muted: #6e7681; --accent: #0078d4;
  --offday: rgb(255 255 255 / 0.03); --grid-line: #2b2b2b; --summary: #e5e5e5; --milestone: #818cf8;
  --baseline: #5a5a5a; --link: #858585; --critical: #f14c4c;
  --bar-task: #10b981; --bar-done: #34d399;
  --bar-task-complete: #312e81; --bar-done-complete: #818cf8;
  --bar-task-blocked: #7f1d1d; --bar-done-blocked: #f14c4c;
  --bar-task-review: #78350f; --bar-done-review: #fbbf24;
  --bar-sumdone: #34d399;
  --pill-progress-bg: rgb(16 185 129 / 0.18); --pill-progress-fg: #34d399;
  --pill-blocked-bg: rgb(244 76 76 / 0.16); --pill-blocked-fg: #f14c4c;
  --pill-review-bg: rgb(251 191 36 / 0.14); --pill-review-fg: #fcd34d;
  --pill-complete-bg: rgb(129 140 248 / 0.16); --pill-complete-fg: #a5b4fc;
  --shadow: 0 8px 28px rgb(0 0 0 / 0.55);
}
* { box-sizing: border-box; }
html, body { height: 100%; margin: 0; }
body { background: var(--bg-canvas); color: var(--text); font: 13px/1.4 'Inter Variable', system-ui, -apple-system, 'Segoe UI', sans-serif; overflow: hidden; }
[hidden] { display: none !important; }
#app { display: flex; height: 100%; }
button, input, select, textarea { font: inherit; color: inherit; }
button { display: inline-flex; align-items: center; justify-content: center; gap: 5px; padding: 4px 9px; border: 1px solid var(--border-strong); border-radius: 6px; background: var(--bg-control); cursor: pointer; white-space: nowrap; }
button:hover:not(:disabled) { border-color: var(--accent); }
button:disabled { opacity: 0.4; cursor: default; }
button.icon { padding: 5px 6px; }
button.on { background: var(--accent); border-color: var(--accent); color: white; }
input:not([type='checkbox']):not([type='range']), select { border: 1px solid var(--border-strong); border-radius: 6px; padding: 4px 8px; background: var(--bg-control); }
:focus-visible { outline: 1.5px solid var(--border-focus); outline-offset: 1px; }

.sidebar { width: 270px; flex: none; min-height: 0; display: flex; flex-direction: column; border-right: 1px solid var(--border-strong); background: var(--bg-chrome); }
.sidebar.closed { width: 40px; }
.sidebar.closed .brand, .sidebar.closed .side-body, .sidebar.closed footer { display: none; }
.sidebar header { display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 8px 6px 8px 12px; border-bottom: 1px solid var(--border-subtle); }
.sidebar.closed header { justify-content: center; padding: 8px 4px; }
.brand { font-weight: 700; }
.side-body { flex: 1; min-height: 0; overflow: auto; padding: 12px; display: flex; flex-direction: column; gap: 16px; }
.side-body h2 { margin: 0; font-size: 16px; line-height: 1.25; }
.description { margin: 0; color: var(--text-secondary); white-space: pre-line; }
.stats { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; margin: 0; }
.stat { min-width: 0; padding: 6px 8px; border: 1px solid var(--border-strong); border-radius: 6px; background: var(--bg-canvas); }
.stat dt { color: var(--text-muted); font-size: 9px; font-weight: 600; letter-spacing: 0.05em; text-transform: uppercase; }
.stat dd { margin: 2px 0 0; font-size: 13px; font-weight: 650; overflow-wrap: anywhere; }
.side-section h3 { margin: 0 0 6px; color: var(--text-secondary); font-size: 10px; font-weight: 600; letter-spacing: 0.05em; text-transform: uppercase; }
.side-section p { margin: 4px 0; color: var(--text-secondary); }
.side-section ul { margin: 0; padding-left: 16px; color: var(--text-secondary); }
.side-section li { margin: 2px 0; }
.status-list { display: flex; flex-wrap: wrap; gap: 4px; }
.sidebar footer { padding: 8px 12px; border-top: 1px solid var(--border-subtle); color: var(--text-muted); font-size: 10px; }
.legend { display: flex; flex-wrap: wrap; gap: 5px 10px; color: var(--text-secondary); font-size: 11px; }
.legend-item { display: inline-flex; align-items: center; gap: 4px; }
.swatch { display: inline-block; width: 12px; height: 8px; border-radius: 2px; background: var(--bar-task); }
.swatch.done { background: var(--bar-done); }
.swatch.blocked { background: var(--bar-task-blocked); }
.swatch.review { background: var(--bar-task-review); }
.swatch.complete { background: var(--bar-task-complete); }
.swatch.summary { background: var(--summary); }
.swatch.milestone { width: 8px; height: 8px; border-radius: 0; transform: rotate(45deg); background: var(--milestone); }
.swatch.baseline { height: 3px; background: var(--baseline); }
.swatch.critical { background: transparent; border: 2px solid var(--critical); }
.swatch.link { height: 2px; background: var(--link); }
.swatch.today { width: 0; height: 12px; border-left: 2px dashed var(--accent); border-radius: 0; background: transparent; }

main { flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column; }
.toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; padding: 6px 8px; border-bottom: 1px solid var(--border-strong); background: var(--bg-chrome); }
.grow { flex: 1; }
.segmented { display: flex; }
.segmented button { border-radius: 0; margin-left: -1px; }
.segmented button:first-child { border-radius: 6px 0 0 6px; }
.segmented button:last-child { border-radius: 0 6px 6px 0; }
.zoom-controls { display: flex; align-items: center; gap: 4px; }
.zoom-slider { width: 90px; accent-color: var(--accent); }
.zoom-level { min-width: 38px; text-align: right; color: var(--text-secondary); font-size: 12px; }
.check { display: flex; align-items: center; gap: 6px; white-space: nowrap; }
.critical { margin: 0 6px; }
input[type='search'] { width: 140px; }
.menu { position: relative; }
.popup { position: absolute; right: 0; top: calc(100% + 4px); z-index: 30; min-width: 190px; max-height: 70vh; overflow: auto; display: flex; flex-direction: column; gap: 6px; margin: 0; padding: 10px; background: var(--bg-elevated); border: 1px solid var(--border-strong); border-radius: 8px; box-shadow: var(--shadow); }
.workspace { --grid-width: 720px; flex: 1; min-height: 0; display: flex; }
.pane { min-width: 0; min-height: 0; background: var(--bg-canvas); }
.grid-pane { flex: none; width: var(--grid-width); overflow: auto; border-right: 1px solid var(--border-strong); }
.gantt-pane { flex: 1; overflow: auto; }
.splitter { flex: none; width: 6px; background: var(--border-strong); cursor: col-resize; }
.workspace.view-grid .gantt-pane, .workspace.view-grid .splitter { display: none; }
.workspace.view-grid .grid-pane { width: 100%; border-right: 0; }
.workspace.view-gantt .grid-pane, .workspace.view-gantt .splitter { display: none; }

table.grid { border-collapse: separate; border-spacing: 0; width: max-content; min-width: 100%; font-size: 12px; }
table.grid th, table.grid td { height: 30px; padding: 0 9px; border-bottom: 1px solid var(--border-subtle); text-align: left; line-height: 18px; white-space: nowrap; }
table.grid th { position: sticky; top: 0; z-index: 1; height: 46px; border-bottom: 1px solid var(--border-strong); background: var(--bg-elevated); color: var(--text-secondary); font-weight: 600; }
table.grid tbody tr:nth-child(even) { background: var(--bg-chrome); }
table.grid tbody tr:hover { background: var(--bg-row-hover); }
table.grid tbody tr.summary .name { font-weight: 600; }
table.grid tbody tr.critical td:first-child { box-shadow: inset 3px 0 0 var(--critical); }
.align-right { text-align: right !important; }
.align-center { text-align: center !important; }
.name { display: inline-flex; align-items: center; gap: 3px; }
.chevron { display: inline-flex; align-items: center; justify-content: center; width: 16px; height: 16px; flex: none; padding: 0; border: 0; background: none; color: var(--text-secondary); cursor: pointer; }
span.chevron { cursor: default; }
.diamond { display: inline-block; width: 8px; height: 8px; background: var(--milestone); transform: rotate(45deg); }
.ellipsis { overflow: hidden; text-overflow: ellipsis; }
.pill { display: inline-block; padding: 1px 7px; border: 1px solid var(--border-subtle); border-radius: 999px; background: var(--bg-chrome); color: var(--text-secondary); font-size: 11px; font-weight: 600; }
.pill.in_progress { border-color: transparent; background: var(--pill-progress-bg); color: var(--pill-progress-fg); }
.pill.blocked { border-color: transparent; background: var(--pill-blocked-bg); color: var(--pill-blocked-fg); }
.pill.in_review { border-color: transparent; background: var(--pill-review-bg); color: var(--pill-review-fg); }
.pill.complete { border-color: transparent; background: var(--pill-complete-bg); color: var(--pill-complete-fg); }
.notes-btn { padding: 0 4px; border: 0; background: none; color: var(--text-muted); cursor: pointer; }
.notes-btn.has { color: var(--accent); }
.tick { color: var(--accent); font-weight: 700; }
.tick.off { color: var(--text-muted); }
.empty { margin: 0; padding: 16px; color: var(--text-muted); }

.gantt-head { position: sticky; top: 0; z-index: 2; display: flex; flex-direction: column; height: 46px; background: var(--bg-elevated); border-bottom: 1px solid var(--border-strong); color: var(--text-secondary); }
.tier { position: relative; height: 50%; }
.segment { position: absolute; top: 0; bottom: 0; overflow: hidden; border-right: 1px solid var(--border-strong); border-bottom: 1px solid var(--border-subtle); font-size: 11px; font-weight: 600; line-height: 22px; white-space: nowrap; }
.segment span { padding: 0 6px; }
.segment.center { text-align: center; font-weight: 500; }
.segment.center span { padding: 0; }
.segment.today { background: var(--accent); color: white; }
svg.gantt { display: block; }
.gantt .grid { stroke: var(--grid-line); stroke-width: 1; }
.gantt .off { fill: var(--offday); }
.gantt .today { stroke: var(--accent); stroke-width: 1.5; stroke-dasharray: 4 3; }
.gantt .link path { stroke: var(--link); stroke-width: 1.3; fill: none; }
.gantt .link .head { fill: var(--link); stroke: none; }
.gantt .link.critical path { stroke: var(--critical); stroke-width: 2; }
.gantt .link.critical .head { fill: var(--critical); }
.gantt .task { fill: var(--bar-task); }
.gantt .done { fill: var(--bar-done); }
.gantt .task.complete { fill: var(--bar-task-complete); }
.gantt .done.complete { fill: var(--bar-done-complete); }
.gantt .task.blocked { fill: var(--bar-task-blocked); }
.gantt .done.blocked { fill: var(--bar-done-blocked); }
.gantt .task.in_review { fill: var(--bar-task-review); }
.gantt .done.in_review { fill: var(--bar-done-review); }
.gantt .sum { fill: var(--summary); }
.gantt .sumdone { fill: var(--bar-sumdone); }
.gantt .milestone { fill: var(--milestone); }
.gantt .baseline { fill: var(--baseline); }
.gantt .bar { cursor: pointer; }
.gantt .critical .task, .gantt .critical .milestone, .gantt .critical .sum { stroke: var(--critical); stroke-width: 2.5; }
.gantt text { fill: var(--text-secondary); font-size: 11px; pointer-events: none; }

.notes-drawer { position: fixed; top: 0; right: 0; bottom: 0; width: min(460px, 100vw); z-index: 20; display: flex; flex-direction: column; gap: 10px; padding: 16px; background: var(--bg-elevated); border-left: 1px solid var(--border-strong); box-shadow: var(--shadow); }
.notes-drawer header { display: flex; justify-content: space-between; align-items: start; gap: 8px; }
.notes-drawer h2 { margin: 2px 0 0; font-size: 16px; }
.notes-drawer small { color: var(--text-muted); }
.notes-body { flex: 1; overflow: auto; line-height: 1.55; }
.notes-body p { margin: 6px 0; }
.notes-body a { color: var(--accent); }
.notes-body pre { overflow: auto; background: var(--bg-chrome); padding: 10px; border-radius: 6px; }
.notes-body code { font-family: ui-monospace, monospace; }
.muted { color: var(--text-muted); }
.warning { margin-top: 8px; padding: 8px 10px; border: 1px solid #f59e0b; border-radius: 6px; background: #fef3c7; color: #78350f; }
:root[data-theme='dark'] .warning { border-color: rgb(251 191 36 / 0.35); background: rgb(251 191 36 / 0.14); color: #fcd34d; }
`

const zoomFor = (schedule: Schedule): number => {
  const span = toDay(schedule.end) - toDay(schedule.start) + 1
  return span <= 180 ? PX_PER_DAY.day : span <= 730 ? PX_PER_DAY.week : PX_PER_DAY.year
}

function renderSidebar(doc: Doc, schedule: Schedule, stats: [string, string][], generated: string): string {
  const project = doc.project
  const holidays = project.calendar.holidays ?? []
  const customColumns = project.columns ?? []
  const statuses = STATUSES.map((status) => ({
    status,
    label: STATUS_LABELS[status],
    count: doc.tasks.filter((task) => task.status === status).length,
  }))
  const workdays = project.calendar.workdays.map((day) => day[0].toUpperCase() + day.slice(1)).join(', ')
  const holidayList = holidays.length
    ? `<ul>${holidays.map((holiday) => `<li><code>${escapeHTML(holiday.date)}</code>${holiday.name ? ` — ${escapeHTML(holiday.name)}` : ''}</li>`).join('')}</ul>`
    : '<p>None</p>'
  const customList = customColumns.length
    ? `<ul>${customColumns
        .map((column) => {
          const options = column.options?.length ? ` (${column.options.map(escapeHTML).join(', ')})` : ''
          return `<li>${escapeHTML(column.name)} <span class="pill">${escapeHTML(column.type)}</span>${options}</li>`
        })
        .join('')}</ul>`
    : '<p>None</p>'
  const ignored = schedule.ignored.length
    ? `<div class="warning" role="alert"><strong>Circular dependencies ignored:</strong> ${schedule.ignored.map((item) => `<code>${escapeHTML(item.path.join(' → '))}</code>`).join('; ')}</div>`
    : ''
  return `<nav class="sidebar" id="sidebar" aria-label="Project details">
  <header><span class="brand">NoctuaPlan</span><button class="icon" id="toggle-sidebar" aria-label="Toggle project details" aria-expanded="true" title="Toggle project details">▤</button></header>
  <div class="side-body">
    <div><h2>${escapeHTML(project.name)}</h2>${project.description ? `<p class="description">${escapeHTML(project.description)}</p>` : ''}</div>
    <dl class="stats">${stats.map(([label, value]) => `<div class="stat"><dt>${escapeHTML(label)}</dt><dd>${escapeHTML(value)}</dd></div>`).join('')}</dl>
    <section class="side-section"><h3>Calendar</h3><p><strong>Working days:</strong> ${escapeHTML(workdays)}</p><p><strong>Project start:</strong> ${escapeHTML(project.start_date)}</p><p><strong>Currency:</strong> ${escapeHTML(project.currency)}</p></section>
    <section class="side-section"><h3>Status</h3><div class="status-list">${statuses.map((item) => `<span class="pill ${item.status}">${escapeHTML(item.label)}: ${item.count}</span>`).join('')}</div></section>
    <section class="side-section"><h3>Holidays</h3>${holidayList}</section>
    <section class="side-section"><h3>Custom columns</h3>${customList}</section>
    <section class="side-section"><h3>Legend</h3>
      <div class="legend">
        <span class="legend-item"><span class="swatch"></span> Task</span>
        <span class="legend-item"><span class="swatch done"></span> Progress</span>
        <span class="legend-item"><span class="swatch blocked"></span> Blocked</span>
        <span class="legend-item"><span class="swatch review"></span> In Review</span>
        <span class="legend-item"><span class="swatch complete"></span> Complete</span>
        <span class="legend-item"><span class="swatch summary"></span> Summary</span>
        <span class="legend-item"><span class="swatch milestone"></span> Milestone</span>
        <span class="legend-item"><span class="swatch baseline"></span> Baseline</span>
        <span class="legend-item"><span class="swatch critical"></span> Critical path</span>
        <span class="legend-item"><span class="swatch link"></span> Dependency</span>
        <span class="legend-item"><span class="swatch today"></span> Today</span>
      </div>
    </section>
    ${ignored}
  </div>
  <footer>Exported from NoctuaPlan on ${escapeHTML(generated)}.</footer>
</nav>`
}

function renderToolbar(columns: ExportColumn[], assignees: string[], defaultPxPerDay: number): string {
  const presets = (['day', 'week', 'month', 'year'] as const)
    .map((zoom) => `<option value="${zoom}"${Math.abs(PX_PER_DAY[zoom] - defaultPxPerDay) < 0.01 ? ' selected' : ''}>${{ day: 'Days', week: 'Weeks', month: 'Months', year: 'Years' }[zoom]}</option>`)
    .join('')
  const checks = columns
    .map((column) => `<label class="check"><input type="checkbox" data-column="${escapeHTML(column.key)}"${column.visible ? ' checked' : ''}${column.key === 'name' ? ' disabled' : ''} /> ${escapeHTML(column.title)}</label>`)
    .join('')
  const assigneeOptions = ['<option value="">All assignees</option>', ...assignees.map((name) => `<option value="${escapeHTML(name)}">${escapeHTML(name)}</option>`)].join('')
  return `<div class="toolbar" role="toolbar" aria-label="Report tools">
  <div class="segmented" role="group" aria-label="View mode">
    <button data-view="split" aria-pressed="true" class="on">Split View</button>
    <button data-view="grid" aria-pressed="false">Grid Only</button>
    <button data-view="gantt" aria-pressed="false">Gantt Only</button>
  </div>
  <div class="zoom-controls" role="group" aria-label="Gantt zoom">
    <select id="zoom-preset" aria-label="Zoom preset">${presets}<option value="custom" disabled>Custom</option></select>
    <button class="icon" id="zoom-out" title="Zoom out (Ctrl+wheel over Gantt)" aria-label="Zoom out">−</button>
    <input class="zoom-slider" id="zoom-slider" type="range" min="0" max="100" step="1" value="${zoomSlider(defaultPxPerDay)}" aria-label="Gantt zoom" />
    <button class="icon" id="zoom-in" title="Zoom in (Ctrl+wheel over Gantt)" aria-label="Zoom in">+</button>
    <span class="zoom-level" id="zoom-level" aria-live="polite">${zoomPercent(defaultPxPerDay)}%</span>
  </div>
  <label class="check critical"><input type="checkbox" id="critical" /> Highlight Critical Path</label>
  <span class="grow"></span>
  <input type="search" id="filter-search" placeholder="Filter tasks" aria-label="Filter tasks" />
  <select id="filter-assignee" aria-label="Filter by assignee">${assigneeOptions}</select>
  <div class="menu">
    <button id="columns-btn" aria-expanded="false">Columns</button>
    <div class="popup" id="columns-popup" hidden>${checks}<button id="reset-columns">Reset columns</button></div>
  </div>
  <button class="icon" id="theme-toggle" title="Theme" aria-label="Theme">☾</button>
</div>`
}

function buildModel(doc: Doc, schedule: Schedule, options: HtmlExportOptions, todayISO: ISODate): ExportModel {
  const project = doc.project
  const renderNotesHTML = options.renderNotes ?? ((markdown: string) => `<pre>${escapeHTML(markdown)}</pre>`)
  const defaultColumns = allColumns(doc, { order: [], hidden: {}, widths: {} })
  const columns = allColumns(doc, options.columnPrefs ?? { order: [], hidden: {}, widths: {} })
  const columnModel: ExportColumn[] = columns.map((column) => ({
    key: column.key,
    title: column.title,
    width: column.width,
    align: column.align ?? null,
    kind: column.key === 'name' ? 'name' : column.key === 'status' ? 'status' : column.key === 'notes' ? 'notes' : column.editor === 'checkbox' ? 'checkbox' : 'text',
    visible: column.visible,
    defaultVisible: defaultColumns.find((item) => item.key === column.key)?.visible ?? true,
  }))
  const rows: ExportRow[] = doc.tasks.map((task) => {
    const c = schedule.tasks.get(task.id)!
    const cells: Record<string, string> = {}
    for (const column of columns) cells[column.key] = cellText(column.key, task, c, schedule, project.currency)
    return {
      id: task.id,
      parent_id: task.parent_id ?? null,
      wbs: c.wbs,
      row: c.row,
      depth: c.depth,
      name: task.name,
      status: task.status,
      assignee: task.assignee ?? '',
      duration: c.duration,
      start: c.start,
      end: c.end,
      percent: c.percent,
      float: c.float,
      critical: c.critical,
      summary: c.summary,
      milestone: c.milestone,
      baselineStart: c.baselineStart ?? null,
      baselineEnd: c.baselineEnd ?? null,
      cells,
      hasNotes: !!task.notes,
      notesHTML: task.notes ? renderNotesHTML(task.notes) : null,
    }
  })
  const workingWeekdays = project.calendar.workdays
    .map((day) => (WEEKDAYS as readonly string[]).indexOf(day))
    .filter((index) => index >= 0)
  return {
    columns: columnModel,
    rows,
    links: schedule.links.map((link) => ({ pred: link.pred, succ: link.succ, type: link.type, critical: link.critical })),
    start: schedule.start,
    end: schedule.end,
    today: todayISO,
    defaultPxPerDay: zoomFor(schedule),
    rowHeight: ROW_HEIGHT,
    workingWeekdays,
    holidayDays: (project.calendar.holidays ?? []).map((holiday) => toDay(holiday.date)),
  }
}

export function exportHTML(doc: Doc, schedule: Schedule, options: HtmlExportOptions = {}): string {
  const project = doc.project
  const calendar = new WorkCalendar(project.calendar)
  const todayISO = options.today ?? today()
  const generated = (options.generatedAt ?? new Date()).toISOString().replace('T', ' ').slice(0, 16) + ' UTC'
  const model = buildModel(doc, schedule, options, todayISO)

  const rows = doc.tasks.map((task) => ({ task, c: schedule.tasks.get(task.id)! }))
  const leaves = rows.filter(({ c }) => !c.summary)
  const totalDays = leaves.reduce((sum, { c }) => sum + c.duration, 0)
  const doneDays = leaves.reduce((sum, { c }) => sum + c.duration * c.percent, 0)
  const progress = totalDays ? Math.round(doneDays / totalDays) : leaves.length ? Math.round(leaves.reduce((sum, { c }) => sum + c.percent, 0) / leaves.length) : 0
  const cost = leaves.reduce((sum, { c }) => sum + c.cost, 0)
  const hours = leaves.reduce((sum, { c }) => sum + c.hours, 0)
  const milestones = rows.filter(({ c }) => c.milestone).length
  const workingDays = rows.length ? calendar.count(schedule.start, schedule.end) : 0
  const stats: [string, string][] = [
    ['Start', schedule.start],
    ['Finish', schedule.end],
    ['Tasks', String(rows.length)],
    ['Milestones', String(milestones)],
    ['Progress', `${progress}%`],
    ['Working days', String(workingDays)],
    ['Est. cost', formatMoney(cost, project.currency)],
    ['Est. hours', formatHours(hours)],
  ]
  const assignees = [...new Set(doc.tasks.flatMap((task) => (task.assignee ?? '').split(',').map((name) => name.trim())).filter(Boolean))].sort()
  const safeJSON = JSON.stringify(model)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHTML(project.name)} · NoctuaPlan</title>
<style>${css}</style>
</head>
<body>
<div id="app">
${renderSidebar(doc, schedule, stats, generated)}
<main>
${renderToolbar(model.columns, assignees, model.defaultPxPerDay)}
<div class="workspace view-split" id="workspace">
  <div class="pane grid-pane" id="grid-pane"><div id="grid-content"></div></div>
  <div class="splitter" id="splitter" role="separator" aria-orientation="vertical"></div>
  <div class="pane gantt-pane" id="gantt-pane"><div id="gantt-content"></div></div>
</div>
<noscript><p class="empty">Enable JavaScript to use the interactive report.</p></noscript>
</main>
<aside class="notes-drawer" id="notes-drawer" aria-label="Task notes" hidden>
  <header>
    <div><small id="notes-sub"></small><h2 id="notes-title"></h2></div>
    <button class="icon" id="close-notes" aria-label="Close notes">×</button>
  </header>
  <div class="notes-body" id="notes-body"></div>
</aside>
</div>
<script id="noctuaplan-data" type="application/json">${safeJSON}</script>
<script>${viewerJS}</script>
</body>
</html>
`
}
