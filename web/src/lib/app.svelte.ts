// The application state: the open project, its schedule, editing, undo/redo
// and synchronization with the files on disk.
import { api, ApiError, type Change, type ProjectInfo } from './api'
import { allColumns, type ColumnPrefs } from './columns'
import { applyEdit, forSave, ROLLED_UP, setBaseline } from './edit'
import { History } from './history'
import type { PluginInfo, PluginList } from './plugins/protocol'
import { saveFile } from './save'
import { computeSchedule } from './schedule'
import { exportHTML } from '../utils/htmlExport'
import { renderMarkdown } from './markdown'
import { clampZoom, PX_PER_DAY, type Zoom } from './timeline'
import { indent, insertBelow, move, outdent, remove, type DropPosition } from './tree'
import type { Doc } from './types'

export type ViewMode = 'split' | 'grid' | 'gantt'

export interface DialogChoice {
  value: string
  label: string
  description?: string
}

export interface DialogRequest {
  title: string
  message?: string
  input?: string
  choices?: DialogChoice[]
  confirmLabel: string
  danger?: boolean
  resolve: (value: string | null) => void
}

interface Prefs {
  view: ViewMode
  pxPerDay: number
  critical: boolean
  split: number
  sidebar: boolean
  columns: ColumnPrefs
}

const PREFS = 'noctuaplan.prefs'
const defaults: Prefs = { view: 'split', pxPerDay: PX_PER_DAY.day, critical: false, split: 0, sidebar: true, columns: { order: [], hidden: {}, widths: {} } }

function load<T>(key: string, fallback: T): T {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) ?? '{}')
    if (parsed && typeof parsed.zoom === 'string' && parsed.pxPerDay === undefined) {
      parsed.pxPerDay = PX_PER_DAY[parsed.zoom as Zoom] ?? PX_PER_DAY.day
      delete parsed.zoom
    }
    return { ...fallback, ...parsed }
  } catch {
    return fallback
  }
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

class App {
  projects = $state.raw<ProjectInfo[]>([])
  slug = $state<string | null>(null)
  doc = $state.raw<Doc | null>(null)
  schedule = $derived(this.doc ? computeSchedule(this.doc) : null)
  loadError = $state<string | null>(null)
  savedDoc = $state.raw<Doc | null>(null)
  saveFailed = $state(false)
  conflict = $state<string | null>(null)

  selection = $state.raw<ReadonlySet<string>>(new Set())
  active = $state.raw<{ id: string; key: string } | null>(null)
  editing = $state.raw<{ typed?: string } | null>(null)
  private anchor: string | null = null

  collapsed = $state.raw<ReadonlySet<string>>(new Set())
  search = $state('')
  assignee = $state('')

  prefs = $state<Prefs>(load(PREFS, defaults))
  toasts = $state<{ id: number; text: string; error: boolean }[]>([])
  dialog = $state.raw<DialogRequest | null>(null)
  notesFor = $state<string | null>(null)
  settingsOpen = $state(false)
  activePlugin = $state.raw<PluginInfo | null>(null)
  pluginList = $state.raw<PluginList>({ plugins: [], errors: [] })

  private rev = ''
  private history = new History<Doc>()
  private historyVersion = $state(0)
  private timer: ReturnType<typeof setTimeout> | undefined
  private queue: Promise<unknown> = Promise.resolve()
  private nextToast = 0

  columns = $derived(this.doc ? allColumns(this.doc, this.prefs.columns) : [])
  shownColumns = $derived(this.columns.filter((c) => c.visible))
  canUndo = $derived(this.historyVersion >= 0 && this.history.canUndo)
  canRedo = $derived(this.historyVersion >= 0 && this.history.canRedo)
  dirty = $derived(this.doc !== this.savedDoc)

  assignees = $derived(
    [...new Set((this.doc?.tasks ?? []).flatMap((t) => (t.assignee ?? '').split(',').map((s) => s.trim())).filter(Boolean))].sort(),
  )

  /** The rows on screen: collapsed branches are hidden unless a filter is on. */
  rows = $derived.by(() => {
    const { doc, schedule } = this
    if (!doc || !schedule) return []
    const all = doc.tasks.map((task) => ({ task, c: schedule.tasks.get(task.id)! }))
    const text = this.search.trim().toLowerCase()
    if (text || this.assignee) {
      const parents = new Map(doc.tasks.map((t) => [t.id, t.parent_id]))
      const keep = new Set<string>()
      for (const { task } of all) {
        const tags = (task.assignee ?? '').split(',').map((s) => s.trim())
        if (this.assignee && !tags.includes(this.assignee)) continue
        if (text && !`${task.name} ${task.assignee ?? ''}`.toLowerCase().includes(text)) continue
        for (let id: string | undefined = task.id; id && !keep.has(id); id = parents.get(id)) keep.add(id)
      }
      return all.filter(({ task }) => keep.has(task.id))
    }
    const hidden = new Set<string>()
    return all.filter(({ task }) => {
      const parent = task.parent_id
      if (parent && (hidden.has(parent) || this.collapsed.has(parent))) {
        hidden.add(task.id)
        return false
      }
      return true
    })
  })

  async start() {
    const events = new EventSource('/api/events')
    events.onmessage = (e) => void this.external(JSON.parse(e.data) as Change)
    // Anything may have changed while disconnected.
    events.onopen = () => void this.external({ slug: this.slug ?? '' })
    window.addEventListener('beforeunload', (e) => {
      if (this.dirty) e.preventDefault()
    })
    await Promise.all([this.refreshList(), this.loadPlugins()])
    window.addEventListener('focus', () => void this.loadPlugins())
    const wanted = decodeURIComponent(location.hash.slice(1))
    const first = this.projects.find((p) => p.slug === wanted) ?? this.projects.find((p) => !p.error) ?? this.projects[0]
    if (first) await this.open(first.slug)
  }

  savePrefs() {
    localStorage.setItem(PREFS, JSON.stringify(this.prefs))
  }

  setZoom(pxPerDay: number) {
    const next = clampZoom(pxPerDay)
    if (this.prefs.pxPerDay === next) return
    this.prefs.pxPerDay = next
    this.savePrefs()
  }

  zoomBy(factor: number) {
    this.setZoom(this.prefs.pxPerDay * factor)
  }

  toast(text: string, error = false) {
    const id = ++this.nextToast
    this.toasts.push({ id, text, error })
    setTimeout(() => (this.toasts = this.toasts.filter((t) => t.id !== id)), error ? 8000 : 3500)
  }

  private ask(request: Omit<DialogRequest, 'resolve'>): Promise<string | null> {
    return new Promise((resolve) => {
      this.dialog = {
        ...request,
        resolve: (value) => {
          this.dialog = null
          resolve(value)
        },
      }
    })
  }

  /** Shows a modal alert and resolves when it is dismissed. */
  alert(title: string, message: string): Promise<string | null> {
    return this.ask({ title, message, confirmLabel: 'OK' })
  }

  /** Runs disk operations one at a time, so their results cannot interleave. */
  private run<T>(job: () => Promise<T>): Promise<T | undefined> {
    const next = this.queue.then(job).catch((e) => {
      this.toast(message(e), true)
      return undefined
    })
    this.queue = next
    return next
  }


  async loadPlugins() {
    try {
      this.pluginList = await api.plugins()
    } catch {
      this.pluginList = { plugins: [], errors: [] }
    }
  }

  async refreshList() {
    try {
      this.projects = await api.list()
    } catch (e) {
      this.toast(message(e), true)
    }
  }

  private show(slug: string, rev: string, doc: Doc | null, error: string | null = null) {
    this.slug = slug
    this.rev = rev
    this.doc = doc
    this.savedDoc = doc
    this.loadError = error
    this.conflict = null
    this.saveFailed = false
    this.history.clear()
    this.historyVersion++
  }

  private async fetch(slug: string) {
    try {
      const p = await api.get(slug)
      this.show(slug, p.rev, p.document)
    } catch (e) {
      this.show(slug, '', null, message(e))
    }
  }

  /** Returns false if the user chose to keep unsaved changes. */
  private async leave(): Promise<boolean> {
    await this.flush()
    if (!this.dirty) return true
    const answer = await this.ask({ title: 'Discard unsaved changes?', message: 'The current project has changes that could not be saved.', confirmLabel: 'Discard', danger: true })
    return answer !== null
  }

  async open(slug: string) {
    if (slug === this.slug && this.doc) return
    if (!(await this.leave())) return
    await this.run(async () => {
      await this.fetch(slug)
      location.hash = encodeURIComponent(slug)
      this.collapsed = new Set(load<{ ids: string[] }>(`noctuaplan.collapsed.${slug}`, { ids: [] }).ids)
      this.selection = new Set()
      this.active = null
      this.editing = null
      this.notesFor = null
      this.search = ''
      this.assignee = ''
    })
  }

  private async external(change: Change) {
    await this.refreshList()
    await this.run(async () => {
      if (!this.slug || change.slug !== this.slug) return
      if (change.deleted) {
        this.conflict = 'This project file was deleted or renamed on disk.'
        return
      }
      let latest
      try {
        latest = await api.get(this.slug)
      } catch (e) {
        if (e instanceof ApiError && e.status === 422) {
          if (this.dirty) this.conflict = `The file changed on disk and no longer parses: ${e.message}`
          else this.show(this.slug, '', null, e.message)
        }
        return
      }
      if (latest.rev === this.rev) return
      if (this.dirty) this.conflict = 'This project changed on disk while you had unsaved edits.'
      else {
        this.show(this.slug, latest.rev, latest.document)
        this.toast('Reloaded: the project file changed on disk.')
      }
    })
  }

  private changed() {
    this.historyVersion++
    this.saveFailed = false
    clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.flush(), 400)
  }

  flush(): Promise<unknown> {
    clearTimeout(this.timer)
    return this.run(async () => {
      while (this.doc && this.slug && this.dirty && !this.conflict) {
        const doc = this.doc
        try {
          this.rev = (await api.save(this.slug, forSave(doc, computeSchedule(doc)), this.rev)).rev
          this.savedDoc = doc
        } catch (e) {
          if (e instanceof ApiError && (e.status === 409 || e.status === 404)) {
            this.conflict = e.status === 409 ? 'This project changed on disk, so your edits were not saved.' : 'This project file was deleted or renamed on disk.'
          } else {
            this.saveFailed = true
            this.toast(`Could not save: ${message(e)}`, true)
          }
          return
        }
      }
    })
  }

  async discardAndReload() {
    this.savedDoc = this.doc
    this.conflict = null
    await this.refreshList()
    const slug = this.projects.some((p) => p.slug === this.slug) ? this.slug : this.projects[0]?.slug
    if (slug) await this.run(() => this.fetch(slug))
    else this.show('', '', null)
  }

  async saveAsCopy() {
    const { doc, schedule } = this
    if (!doc || !schedule) return
    await this.run(async () => {
      const copy = forSave(doc, schedule)
      const { slug } = await api.create({ document: copy, name: `${doc.project.name} (my version)` })
      await this.refreshList()
      await this.fetch(slug)
      location.hash = encodeURIComponent(slug)
    })
  }

  /**
   * Applies a change as one undo step. Returns false if it changed nothing or
   * was rejected.
   */
  mutate(change: (draft: Doc) => void): boolean {
    const { doc, schedule } = this
    if (!doc || !schedule) return false
    if (this.conflict) {
      this.toast('Resolve the file conflict above before editing.', true)
      return false
    }
    const draft = structuredClone(doc)
    try {
      change(draft)
    } catch (e) {
      this.toast(message(e), true)
      return false
    }
    if (JSON.stringify(draft) === JSON.stringify(doc)) return false
    const loops = computeSchedule(draft).ignored
    if (loops.length > schedule.ignored.length) {
      this.toast(`Circular dependency rejected: ${loops[loops.length - 1].path.join(' → ')}`, true)
      return false
    }
    this.history.push(doc)
    this.doc = draft
    this.changed()
    return true
  }

  edit(id: string, key: string, value: string | boolean): boolean {
    const ok = this.mutate((d) => applyEdit(d, this.schedule!, id, key, value))
    const c = this.schedule?.tasks.get(id)
    if (ok && key === 'start' && c?.pushed) this.toast(`A predecessor keeps this task from starting before ${c.start}.`)
    return ok
  }

  /** Opens whatever edits this cell. */
  startEdit(id: string, key: string, typed?: string) {
    const editor = this.columns.find((c) => c.key === key)?.editor
    const task = this.doc?.tasks.find((t) => t.id === id)
    if (!task || !editor || editor === 'none') return
    if (editor === 'notes') this.notesFor = id
    else if (this.schedule!.tasks.get(id)!.summary && ROLLED_UP.has(key)) this.toast('This value is rolled up from the child tasks.')
    else if (editor === 'checkbox') this.edit(id, key, !task.custom?.[key.slice('custom:'.length)])
    else {
      this.active = { id, key }
      this.editing = { typed }
    }
  }

  undo() {
    this.step((d) => this.history.undo(d))
  }

  redo() {
    this.step((d) => this.history.redo(d))
  }

  private step(take: (current: Doc) => Doc | undefined) {
    if (!this.doc || this.conflict) return
    const next = take(this.doc)
    if (!next) return
    this.editing = null
    this.doc = next
    this.changed()
  }

  select(id: string, how: 'one' | 'toggle' | 'range' = 'one') {
    if (how === 'toggle') {
      const next = new Set(this.selection)
      if (!next.delete(id)) next.add(id)
      this.selection = next
      this.anchor = id
    } else if (how === 'range' && this.anchor) {
      const ids = this.rows.map((r) => r.task.id)
      const [a, b] = [ids.indexOf(this.anchor), ids.indexOf(id)].sort((x, y) => x - y)
      this.selection = new Set(a < 0 ? [id] : ids.slice(a, b + 1))
    } else {
      this.selection = new Set([id])
      this.anchor = id
    }
    this.active = { id, key: this.active?.key ?? 'name' }
  }

  selectAll() {
    this.selection = new Set(this.rows.map((r) => r.task.id))
  }

  private targets(): ReadonlySet<string> {
    return this.selection.size ? this.selection : new Set(this.active ? [this.active.id] : [])
  }

  indent() {
    const ids = this.targets()
    const parents = new Set<string>()
    const ok = this.mutate((d) => {
      indent(d.tasks, ids)
      for (const t of d.tasks) if (ids.has(t.id) && t.parent_id) parents.add(t.parent_id)
    })
    // Never let the rows just moved disappear into a collapsed parent.
    if (ok) this.setCollapsed([...this.collapsed].filter((id) => !parents.has(id)))
  }

  outdent() {
    this.mutate((d) => outdent(d.tasks, this.targets()))
  }

  move(targetId: string, position: DropPosition) {
    this.mutate((d) => move(d.tasks, this.targets(), targetId, position))
  }

  insert() {
    const after = this.active?.id ?? this.rows.at(-1)?.task.id
    let id = ''
    const open = !!after && !this.collapsed.has(after)
    if (!this.mutate((d) => void (id = insertBelow(d.tasks, after, open)))) return
    this.search = ''
    this.assignee = ''
    this.selection = new Set([id])
    this.anchor = id
    this.active = { id, key: 'name' }
    this.editing = {}
  }

  async removeSelected() {
    const ids = this.targets()
    const doc = this.doc
    if (!doc || !ids.size) return
    const total = doc.tasks.length - remove(structuredClone(doc.tasks), ids).length
    const answer = await this.ask({
      title: `Delete ${total} task${total === 1 ? '' : 's'}?`,
      message: 'Sub-tasks are deleted with their parent. You can undo this.',
      confirmLabel: 'Delete',
      danger: true,
    })
    if (answer === null) return
    const at = this.rows.findIndex((r) => ids.has(r.task.id))
    if (!this.mutate((d) => void (d.tasks = remove(d.tasks, ids)))) return
    const next = this.rows[Math.min(at, this.rows.length - 1)]?.task.id
    this.selection = new Set(next ? [next] : [])
    this.active = next ? { id: next, key: this.active?.key ?? 'name' } : null
  }

  private setCollapsed(ids: Iterable<string>) {
    this.collapsed = new Set(ids)
    localStorage.setItem(`noctuaplan.collapsed.${this.slug}`, JSON.stringify({ ids: [...this.collapsed] }))
  }

  toggle(id: string) {
    const next = new Set(this.collapsed)
    if (!next.delete(id)) next.add(id)
    this.setCollapsed(next)
  }

  expandAll() {
    this.setCollapsed([])
  }

  collapseAll() {
    this.setCollapsed([...(this.schedule?.tasks.values() ?? [])].filter((c) => c.summary).map((c) => c.id))
    this.selection = new Set()
    this.active = null
  }

  baseline() {
    if (this.mutate((d) => setBaseline(d, this.schedule!))) this.toast('Baseline set to the current schedule.')
    else this.toast('The baseline already matches the schedule.')
  }

  async newProject() {
    const name = await this.ask({ title: 'New project', input: 'Untitled project', confirmLabel: 'Create' })
    if (name?.trim()) await this.adopt(() => api.create({ name: name.trim() }))
  }

  async duplicate() {
    const name = this.doc && (await this.ask({ title: 'Duplicate project', input: `${this.doc.project.name} (copy)`, confirmLabel: 'Duplicate' }))
    if (!name?.trim()) return
    await this.flush()
    await this.adopt(() => api.create({ from: this.slug!, name: name.trim() }))
  }

  private async adopt(create: () => Promise<{ slug: string }>) {
    if (!(await this.leave())) return
    const created = await this.run(create)
    if (!created) return
    this.savedDoc = this.doc
    await this.refreshList()
    await this.open(created.slug)
  }

  async rename() {
    const name = this.doc && (await this.ask({ title: 'Rename project', input: this.doc.project.name, confirmLabel: 'Rename' }))
    if (!name?.trim()) return
    await this.flush()
    if (this.dirty) return
    await this.run(async () => {
      const { slug } = await api.rename(this.slug!, name.trim())
      await this.fetch(slug)
      location.hash = encodeURIComponent(slug)
    })
    await this.refreshList()
  }

  async deleteProject() {
    const slug = this.slug
    if (!slug) return
    const name = this.doc?.project.name ?? slug
    const answer = await this.ask({ title: `Delete "${name}"?`, message: `This removes data/projects/${slug}.yaml and cannot be undone.`, confirmLabel: 'Delete project', danger: true })
    if (answer === null) return
    clearTimeout(this.timer)
    await this.run(async () => {
      await api.remove(slug)
      this.show('', '', null)
      this.slug = null
    })
    await this.refreshList()
    const next = this.projects.find((p) => !p.error)
    if (next) await this.open(next.slug)
  }

  async importFile(file: File) {
    if (!/\.yaml$/i.test(file.name)) return this.toast('Choose a .yaml project file.', true)
    const text = await file.text()
    await this.adopt(() => api.importArchive(text))
  }

  async exportYaml(slug: string): Promise<string> {
    const res = await fetch(api.exportUrl(slug))
    if (!res.ok) throw new ApiError(res.status, `Could not export the project (${res.status}).`)
    return res.text()
  }

  /** Validates and gathers everything a directly opened plugin may receive. */
  async preparePluginRun(plugin: PluginInfo): Promise<{ plugin: PluginInfo; slug: string; base: Doc; yaml?: string }> {
    if (!this.doc || !this.slug) throw new Error('Open a project before running a plugin.')
    const slug = this.slug
    await this.flush()
    if (this.slug !== slug) throw new Error('The open project changed; run the plugin again.')
    if (this.conflict) throw new Error('Resolve the file conflict before running a plugin.')
    if (this.saveFailed) throw new Error('Save the project successfully before running a plugin.')
    if (this.dirty) throw new Error('The project has unsaved changes.')
    let yaml: string | undefined
    if (plugin.capabilities.includes('project:read')) yaml = await this.exportYaml(slug)
    if (this.slug !== slug || !this.doc) throw new Error('The open project changed; run the plugin again.')
    return { plugin, slug, base: this.doc, ...(yaml !== undefined && { yaml }) }
  }

  async export() {
    const { slug, doc, schedule } = this
    if (!slug || !doc || !schedule) return
    await this.flush()
    const format = await this.ask({
      title: 'Export project',
      message: 'Choose a format. You will pick where to save the file next.',
      choices: [
        { value: 'yaml', label: 'Project file (.yaml)', description: 'NoctuaPlan project that can be imported again.' },
        { value: 'html', label: 'HTML report', description: 'Single self-contained interactive report with grid, Gantt and notes.' },
      ],
      confirmLabel: 'Export',
    })
    if (format !== 'yaml' && format !== 'html') return
    try {
      if (format === 'yaml') {
        await saveFile({
          name: `${slug}.yaml`,
          mime: 'text/yaml',
          description: 'NoctuaPlan project',
          extensions: ['.yaml'],
          content: () => this.exportYaml(slug),
        })
      } else {
        await saveFile({
          name: `${slug}.html`,
          mime: 'text/html',
          description: 'HTML report',
          extensions: ['.html'],
          content: () => exportHTML(doc, schedule, { renderNotes: renderMarkdown, columnPrefs: this.prefs.columns }),
        })
      }
    } catch (e) {
      this.toast(message(e), true)
    }
  }
}

export const app = new App()
