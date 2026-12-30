// Renders the whole application against an in-memory server.
import { render, screen, within } from '@testing-library/svelte'
import userEvent from '@testing-library/user-event'
import { vi } from 'vitest'
import { api } from '../lib/api'
import { app } from '../lib/app.svelte'
import { doc, task } from '../lib/fixtures'
import { PX_PER_DAY } from '../lib/timeline'
import type { Doc } from '../lib/types'
import App from './App.svelte'

export const sampleDoc = () =>
  doc([
    task('Design', { assignee: 'Ann' }),
    task('Build', { duration: 3, assignee: 'Bob', status: 'blocked' }),
    task('Ship', { duration: 0 }),
  ])

export async function renderApp(document: Doc = sampleDoc()) {
  localStorage.clear()
  location.hash = ''
  Object.assign(app, { slug: null, doc: null, savedDoc: null, conflict: null, editing: null, active: null, dialog: null, toasts: [], settingsOpen: false, activePlugin: null, pluginList: { plugins: [], errors: [] }, notesFor: null })
  app.prefs = { view: 'split', pxPerDay: PX_PER_DAY.day, critical: false, split: 900, sidebar: true, columns: { order: [], hidden: {}, widths: {} } }
  vi.spyOn(api, 'plugins').mockResolvedValue({ plugins: [], errors: [] })
  vi.spyOn(api, 'list').mockResolvedValue([{ slug: 'test', name: 'Test', rev: '1', modified: '' }])
  vi.spyOn(api, 'get').mockImplementation(async () => ({ slug: 'test', rev: '1', document: structuredClone(document) }))
  const save = vi.spyOn(api, 'save').mockResolvedValue({ slug: 'test', rev: '2' })
  const user = userEvent.setup()
  render(App)
  const sheet = await screen.findByRole('application', { name: 'Task sheet' })

  const rows = () => [...sheet.querySelectorAll<HTMLElement>('.line')]
  const names = () => rows().map((r) => r.querySelector('.col-name')!.textContent!.trim())
  const wbs = () => rows().map((r) => r.querySelector('.col-wbs')!.textContent!.trim())
  const cell = (name: string, key: string) => rows()[names().indexOf(name)].querySelector<HTMLElement>(`[class~="col-${key}"]`)!
  const editor = () => sheet.querySelector<HTMLInputElement>('.editor input, .editor select')
  const toasts = () => app.toasts.map((t) => t.text)
  const dialog = () => within(screen.getByRole('dialog'))

  return { user, sheet, save, rows, names, wbs, cell, editor, toasts, dialog }
}
