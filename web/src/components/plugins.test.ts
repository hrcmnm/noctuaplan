import { cleanup, fireEvent, screen, waitFor } from '@testing-library/svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError } from '../lib/api'
import { app } from '../lib/app.svelte'
import { doc, task } from '../lib/fixtures'
import type { PluginInfo } from '../lib/plugins/protocol'
import type { Doc } from '../lib/types'
import { renderApp, sampleDoc } from './test-app'

const plugin = (over: Partial<PluginInfo> = {}): PluginInfo => ({
  id: 'tracker-sync',
  name: 'Tracker Sync',
  version: '1.0.0',
  description: 'Synchronizes tasks',
  entry: 'index.html',
  capabilities: ['project:read', 'project:write', 'files'],
  backend: true,
  ...over,
})

function post(data: unknown, source: MessageEventSource | null, origin = 'null') {
  window.dispatchEvent(new MessageEvent('message', { data, source, origin }))
}

async function openPlugin(user: { click: (target: Element) => Promise<void> }, info = plugin()) {
  vi.mocked(api.plugins).mockResolvedValue({ plugins: [info], errors: [] })
  await app.loadPlugins()
  const { click } = user
  await click(await screen.findByRole('button', { name: info.name }))
  return await screen.findByTitle<HTMLIFrameElement>(info.name)
}

function handshake(iframe: HTMLIFrameElement, info = plugin()) {
  const posted = vi.spyOn(iframe.contentWindow!, 'postMessage')
  post({ noctuaplan: 1, type: 'ready' }, iframe.contentWindow)
  const init = posted.mock.calls[0][0] as { nonce: string; project?: { slug: string; yaml: string } }
  const send = (data: object) => post({ noctuaplan: 1, plugin: info.id, nonce: init.nonce, ...data }, iframe.contentWindow)
  const response = async (id: string) => {
    await vi.waitFor(() => expect(posted.mock.calls.some(([data]) => data.type === 'response' && data.id === id)).toBe(true))
    return posted.mock.calls.map(([data]) => data).find((data) => data.type === 'response' && data.id === id)
  }
  return { posted, init, send, response }
}

function changedPreview(): Doc {
  const next = sampleDoc()
  next.tasks[0].name = 'Design updated'
  next.tasks.push(task('trk-TRK-1', { name: 'Tracker task', custom: undefined }))
  return next
}

beforeEach(() => {
  vi.spyOn(api, 'preview').mockImplementation(async () => ({ document: changedPreview() }))
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    if (String(input).includes('/export')) return new Response('canonical yaml', { status: 200 })
    return new Response('{"error":"not found"}', { status: 404 })
  })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('plugin sidebar and window', () => {
  it('leaves the sidebar unchanged when no plugins exist', async () => {
    await renderApp()
    await waitFor(() => expect(api.plugins).toHaveBeenCalled())
    expect(screen.queryByText('Plugins')).toBeNull()
    expect(screen.queryByRole('button', { name: /Tracker Sync/ })).toBeNull()
  })

  it('opens a plugin directly, handshakes and supplies the canonical project', async () => {
    const { user } = await renderApp()
    const iframe = await openPlugin(user)
    expect(iframe.getAttribute('sandbox')).toBe('allow-scripts')
    expect(iframe.src).toContain('/plugins/tracker-sync/index.html')
    expect(iframe.src).not.toContain('rev=')
    expect(screen.getByText(/Reads the project/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Allow and run' })).toBeNull()
    const host = handshake(iframe)
    expect(host.init.project).toEqual({ slug: 'test', yaml: 'canonical yaml' })
    expect(fetch).toHaveBeenCalledWith('/api/projects/test/export')
  })

  it('resizes with a pointer, remembers the geometry and resets from the header', async () => {
    const { user } = await renderApp()
    const iframe = await openPlugin(user)
    const dialog = document.querySelector<HTMLDialogElement>('dialog.plugin-window')!
    const box = { x: 300, y: 200, width: 600, height: 400, top: 200, left: 300, right: 900, bottom: 600, toJSON: () => ({}) }
    vi.spyOn(dialog, 'getBoundingClientRect').mockReturnValue(box as DOMRect)
    const originalSrc = iframe.src

    const handle = dialog.querySelector<HTMLElement>('[data-resize="se"]')!
    await fireEvent.pointerDown(handle, { pointerId: 7, clientX: 900, clientY: 600 })
    expect(dialog.classList.contains('resized')).toBe(false)
    expect(dialog.style.width).toBe('')
    await fireEvent.pointerMove(handle, { pointerId: 7, clientX: 960, clientY: 650 })
    expect(dialog.style.width).toBe('660px')
    expect(dialog.style.height).toBe('450px')
    expect(dialog.style.left).toBe('300px')
    expect(dialog.style.top).toBe('200px')
    expect(iframe.classList.contains('dragging')).toBe(true)
    expect(document.body.classList.contains('plugin-resizing')).toBe(true)
    await fireEvent.pointerUp(handle, { pointerId: 7, clientX: 960, clientY: 650 })
    expect(iframe.classList.contains('dragging')).toBe(false)
    expect(document.body.classList.contains('plugin-resizing')).toBe(false)
    expect(iframe.src).toBe(originalSrc)

    await user.click(screen.getByRole('button', { name: 'Close plugin' }))
    await openPlugin(user)
    const reopened = document.querySelector<HTMLDialogElement>('dialog.plugin-window')!
    expect(reopened.style.width).toBe('660px')
    expect(reopened.style.height).toBe('450px')

    await user.dblClick(reopened.querySelector('header')!)
    expect(reopened.classList.contains('resized')).toBe(false)
    expect(reopened.style.width).toBe('')
    await user.click(screen.getByRole('button', { name: 'Close plugin' }))
  })

  it('shows broken plugins disabled and opens nothing without a document', async () => {
    const { user } = await renderApp()
    vi.mocked(api.plugins).mockResolvedValue({ plugins: [plugin()], errors: [{ directory: 'broken', error: 'bad manifest' }] })
    await app.loadPlugins()
    expect((await screen.findByRole('button', { name: /broken/ })).hasAttribute('disabled')).toBe(true)
    app.doc = null
    await waitFor(() => expect(((screen.getByRole('button', { name: /Tracker Sync/ })) as HTMLButtonElement).disabled).toBe(true))
    await user.click(screen.getByRole('button', { name: /Tracker Sync/ }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('applies a reviewed proposal as one undoable mutation', async () => {
    const { user, save } = await renderApp()
    const iframe = await openPlugin(user)
    const host = handshake(iframe)
    host.send({ type: 'propose', id: 'p', yaml: 'proposed yaml', summary: 'Tracker pull' })
    expect(await screen.findByText('Review project changes')).toBeTruthy()
    expect(screen.getByText('Plugin summary')).toBeTruthy()
    expect(screen.getAllByText('Design updated').length).toBeGreaterThan(0)
    expect(screen.getByText('Added task (1)')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Tracker task' })).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Apply changes' }))
    await waitFor(() => expect(save).toHaveBeenCalled())
    expect(app.doc?.tasks[0].name).toBe('Design updated')
    expect((await host.response('p'))).toMatchObject({ ok: true, data: { outcome: 'applied', yaml: 'canonical yaml' } })
    await user.click(screen.getByRole('button', { name: 'Close plugin' }))
    await user.keyboard('{Control>}z{/Control}')
    expect(app.doc?.tasks[0].name).toBe('Design')
    expect(app.doc?.tasks.some((t) => t.id === 'trk-TRK-1')).toBe(false)
  })


  it('renders readable added, removed, changed and reordered review sections', async () => {
    const next = sampleDoc()
    next.tasks = [next.tasks[2], { ...next.tasks[0], name: 'Design updated' }, task('new', {
      name: 'New work',
      assignee: 'Ann',
      predecessors: [{ id: 'Design', type: 'FS', lag: 2 }],
      notes: 'First review note\nSecond review note',
      custom: { tracker_key: 'TRK-7' },
    })]
    next.project.columns = [{ id: 'tracker_key', name: 'Tracker key', type: 'text' }]
    vi.mocked(api.preview).mockImplementation(async () => ({ document: next }))
    const { user } = await renderApp()
    const iframe = await openPlugin(user)
    const host = handshake(iframe)
    host.send({ type: 'propose', id: 'p', yaml: 'proposed yaml' })
    await screen.findByText('Review project changes')
    expect(screen.getByText('Added task (1)')).toBeTruthy()
    expect(screen.getByText('Removed task (1)')).toBeTruthy()
    expect(screen.getByText('Changed task (1)')).toBeTruthy()
    expect(screen.getByText('Order changed')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Build' })).toBeTruthy()
    expect(screen.getAllByText('Notes').length).toBeGreaterThan(0)
    expect(screen.getByText(/First review note/)).toBeTruthy()
    expect(screen.getByText('Design updated FS +2d')).toBeTruthy()
    expect(screen.getAllByText('Tracker key').length).toBeGreaterThan(0)
    expect(screen.getByText('TRK-7')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Reject' }))
    expect((await host.response('p'))).toMatchObject({ ok: true, data: { outcome: 'rejected' } })
  })

  it('rejects a proposal without saving', async () => {
    const { user, save } = await renderApp()
    const iframe = await openPlugin(user)
    const host = handshake(iframe)
    const saves = save.mock.calls.length
    host.send({ type: 'propose', id: 'p', yaml: 'proposed yaml' })
    await screen.findByText('Review project changes')
    await user.click(screen.getByRole('button', { name: 'Reject' }))
    expect((await host.response('p'))).toMatchObject({ ok: true, data: { outcome: 'rejected' } })
    expect(save.mock.calls.length).toBe(saves)
    expect(app.doc?.tasks[0].name).toBe('Design')
  })

  it('answers unchanged without opening the review screen', async () => {
    vi.mocked(api.preview).mockImplementation(async () => ({ document: sampleDoc() }))
    const { user } = await renderApp()
    const iframe = await openPlugin(user)
    const host = handshake(iframe)
    host.send({ type: 'propose', id: 'p', yaml: 'same yaml' })
    expect((await host.response('p'))).toMatchObject({ ok: true, data: { outcome: 'unchanged' } })
    expect(screen.queryByText('Review project changes')).toBeNull()
  })

  it('refuses application when the project changed while review was open', async () => {
    const { user } = await renderApp()
    const iframe = await openPlugin(user)
    const host = handshake(iframe)
    host.send({ type: 'propose', id: 'p', yaml: 'proposed yaml' })
    await screen.findByText('Review project changes')
    app.doc = structuredClone(app.doc)
    await user.click(screen.getByRole('button', { name: 'Apply changes' }))
    expect((await host.response('p'))).toMatchObject({ ok: false, error: expect.stringContaining('project changed'), yaml: 'canonical yaml' })
    expect(screen.queryByText('Review project changes')).toBeNull()
    expect(app.doc?.tasks[0].name).toBe('Design')
  })

  it('reports save failure after apply and does not claim success', async () => {
    const { user, save } = await renderApp()
    save.mockRejectedValue(new ApiError(500, 'disk full'))
    const iframe = await openPlugin(user)
    const host = handshake(iframe)
    host.send({ type: 'propose', id: 'p', yaml: 'proposed yaml' })
    await screen.findByText('Review project changes')
    await user.click(screen.getByRole('button', { name: 'Apply changes' }))
    expect((await host.response('p'))).toMatchObject({ ok: false, error: expect.stringContaining('could not be saved') })
    expect(app.saveFailed).toBe(true)
  })


  it('a fatal plugin message clears an open review', async () => {
    const { user } = await renderApp()
    const iframe = await openPlugin(user)
    const host = handshake(iframe)
    host.send({ type: 'propose', id: 'p', yaml: 'proposed yaml' })
    await screen.findByText('Review project changes')
    host.send({ type: 'files', id: 'bad', files: [] })
    expect(await screen.findByText(/invalid message/)).toBeTruthy()
    expect(screen.queryByText('Review project changes')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Apply changes' })).toBeNull()
  })

  it('capability refusal returns ok:false and leaves the plugin alive', async () => {
    const limited = plugin({ capabilities: ['project:read'] })
    const { user } = await renderApp()
    const iframe = await openPlugin(user, limited)
    const host = handshake(iframe, limited)
    host.send({ type: 'propose', id: 'p', yaml: 'yaml' })
    expect((await host.response('p'))).toMatchObject({ ok: false, error: expect.stringContaining('permission') })
    expect(screen.getByTitle(limited.name)).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('closing aborts an in-flight backend fetch', async () => {
    let actionSignal: AbortSignal | undefined
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = String(input)
      if (url.includes('/export')) return new Response('canonical yaml', { status: 200 })
      if (url.includes('/actions/')) {
        actionSignal = init?.signal ?? undefined
        return new Promise<Response>(() => {})
      }
      return new Response('{"error":"not found"}', { status: 404 })
    })
    const { user } = await renderApp()
    const iframe = await openPlugin(user)
    const host = handshake(iframe)
    host.send({ type: 'call', id: 'c', action: 'pull', params: {} })
    await waitFor(() => expect(actionSignal).toBeDefined())
    await user.click(screen.getByRole('button', { name: 'Close plugin' }))
    expect(actionSignal?.aborted).toBe(true)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('streams backend progress and result data back to the plugin', async () => {
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = String(input)
      if (url.includes('/export')) return new Response('canonical yaml', { status: 200 })
      if (url.includes('/actions/pull')) {
        return new Response('{"type":"progress","message":"half","percent":50}\n{"type":"result","message":"done","data":{"x":1}}\n', { status: 200 })
      }
      return new Response('{"error":"not found"}', { status: 404 })
    })
    const { user } = await renderApp()
    const iframe = await openPlugin(user)
    const host = handshake(iframe)
    host.send({ type: 'call', id: 'c', action: 'pull', params: { token: 'secret' } })
    expect((await host.response('c'))).toMatchObject({ ok: true, data: { message: 'done', data: { x: 1 } } })
    expect(host.posted.mock.calls.map(([data]) => data)).toContainEqual(expect.objectContaining({ type: 'progress', id: 'c', message: 'half', percent: 50 }))
    const actionBody = JSON.parse(vi.mocked(fetch).mock.calls.find(([url]) => String(url).includes('/actions/'))![1]!.body as string)
    expect(actionBody.project).toEqual({ slug: 'test', yaml: 'canonical yaml' })
    expect(actionBody.params).toEqual({ token: 'secret' })
  })

  it('lists offered files and save buttons while the run stays open', async () => {
    const { user } = await renderApp()
    const iframe = await openPlugin(user)
    const host = handshake(iframe)
    host.send({ type: 'files', id: 'f', files: [{ name: 'snapshot.txt', mime: 'text/plain', content: 'body' }] })
    expect(await screen.findByText('snapshot.txt')).toBeTruthy()
    expect(screen.getByTitle(plugin().name)).toBeTruthy()
    expect((await host.response('f'))).toMatchObject({ ok: true, data: { accepted: 1 } })
    const write = vi.fn().mockResolvedValue(undefined)
    const closeWritable = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(window, 'showSaveFilePicker', { value: vi.fn(async () => ({ createWritable: async () => ({ write, close: closeWritable }) })), configurable: true })
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(write).toHaveBeenCalledWith('body')
    expect(closeWritable).toHaveBeenCalled()
    delete (window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker
  })

  it('close(message) closes the window and toasts the message', async () => {
    const { user, toasts } = await renderApp()
    const iframe = await openPlugin(user)
    const host = handshake(iframe)
    host.send({ type: 'close', message: 'Synchronization complete' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(toasts()).toContain('Synchronization complete')
    expect(app.activePlugin).toBeNull()
  })

  it('ends the run and removes the iframe when it loads a second time', async () => {
    const { user } = await renderApp()
    const iframe = await openPlugin(user)
    fireEvent.load(iframe)
    expect(screen.getByTitle(plugin().name)).toBeTruthy()
    fireEvent.load(iframe)
    expect(await screen.findByText(/navigated or reloaded/)).toBeTruthy()
    expect(screen.queryByTitle(plugin().name)).toBeNull()
  })


  it('creates the vault before opening a vault plugin and only then hands over the project', async () => {
    const vaultPlugin = plugin({ id: 'git-sync', name: 'Git Sync', capabilities: ['project:read', 'project:write', 'vault'] })
    vi.spyOn(api, 'vaultStatus').mockResolvedValue({ initialized: false, unlocked: false })
    const unlock = vi.spyOn(api, 'vaultUnlock').mockResolvedValue({ initialized: true, unlocked: true })
    const { user } = await renderApp()
    vi.mocked(api.plugins).mockResolvedValue({ plugins: [vaultPlugin], errors: [] })
    await app.loadPlugins()
    await user.click(await screen.findByRole('button', { name: 'Git Sync' }))
    expect(await screen.findByText('Create a vault password')).toBeTruthy()
    expect(screen.getByText(/cannot be recovered/)).toBeTruthy()
    await user.type(screen.getByLabelText('Password'), 'short')
    await user.type(screen.getByLabelText('Repeat password'), 'short')
    await user.click(screen.getByRole('button', { name: 'Create vault' }))
    expect(await screen.findByText(/at least 8 characters/)).toBeTruthy()
    expect(unlock).not.toHaveBeenCalled()
    await user.clear(screen.getByLabelText('Password'))
    await user.clear(screen.getByLabelText('Repeat password'))
    await user.type(screen.getByLabelText('Password'), 'correct horse')
    await user.type(screen.getByLabelText('Repeat password'), 'correct horse')
    await user.click(screen.getByRole('button', { name: 'Create vault' }))
    expect(unlock).toHaveBeenCalledWith('correct horse')
    const iframe = await screen.findByTitle<HTMLIFrameElement>('Git Sync')
    const host = handshake(iframe, vaultPlugin)
    expect(host.init.project).toEqual({ slug: 'test', yaml: 'canonical yaml' })
  })

  it('unlocks an existing vault, supports reset after a forgotten password and locks from the header', async () => {
    const vaultPlugin = plugin({ id: 'git-sync', name: 'Git Sync', capabilities: ['project:read', 'vault'] })
    vi.spyOn(api, 'vaultStatus').mockResolvedValue({ initialized: true, unlocked: false })
    const unlock = vi.spyOn(api, 'vaultUnlock').mockRejectedValueOnce(new ApiError(401, 'wrong password')).mockResolvedValue({ initialized: true, unlocked: true })
    const lock = vi.spyOn(api, 'vaultLock').mockResolvedValue({ initialized: true, unlocked: false })
    const reset = vi.spyOn(api, 'vaultReset').mockResolvedValue({ initialized: false, unlocked: false })
    const { user } = await renderApp()
    vi.mocked(api.plugins).mockResolvedValue({ plugins: [vaultPlugin], errors: [] })
    await app.loadPlugins()
    await user.click(await screen.findByRole('button', { name: 'Git Sync' }))
    expect(await screen.findByText('Unlock plugin settings')).toBeTruthy()
    await user.type(screen.getByLabelText('Password'), 'wrong password')
    await user.click(screen.getByRole('button', { name: 'Unlock' }))
    expect(await screen.findByText('wrong password')).toBeTruthy()
    await user.clear(screen.getByLabelText('Password'))
    await user.type(screen.getByLabelText('Password'), 'correct horse')
    await user.click(screen.getByRole('button', { name: 'Unlock' }))
    expect(unlock).toHaveBeenLastCalledWith('correct horse')
    await screen.findByTitle('Git Sync')
    await user.click(screen.getByRole('button', { name: 'Lock' }))
    expect(lock).toHaveBeenCalled()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    vi.spyOn(api, 'vaultStatus').mockResolvedValue({ initialized: true, unlocked: false })
    await user.click(await screen.findByRole('button', { name: 'Git Sync' }))
    await user.click(await screen.findByRole('button', { name: 'Forgot password' }))
    expect(screen.getByText(/permanently deletes all encrypted plugin settings/)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Delete vault' }))
    expect(reset).toHaveBeenCalled()
    expect(await screen.findByText('Create a vault password')).toBeTruthy()
  })

  it('shows a corrupt vault error directly on the unlock and reset path', async () => {
    const vaultPlugin = plugin({ id: 'git-sync', name: 'Git Sync', capabilities: ['project:read', 'vault'] })
    vi.spyOn(api, 'vaultStatus').mockResolvedValue({ initialized: true, unlocked: false, error: 'the plugin vault is corrupt or was tampered with' })
    const { user } = await renderApp()
    vi.mocked(api.plugins).mockResolvedValue({ plugins: [vaultPlugin], errors: [] })
    await app.loadPlugins()
    await user.click(await screen.findByRole('button', { name: 'Git Sync' }))
    expect(await screen.findByText('Unlock plugin settings')).toBeTruthy()
    expect(screen.getByText(/corrupt or was tampered with/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Forgot password' })).toBeTruthy()
  })

  it('shows plugin alert requests as an app popup and resolves them when dismissed', async () => {
    const { user } = await renderApp()
    const iframe = await openPlugin(user)
    const host = handshake(iframe)
    host.send({ type: 'alert', id: 'a', title: 'Git conflict', message: 'The file changed remotely' })
    expect(await screen.findByText('Git conflict')).toBeTruthy()
    expect(screen.getByText('The file changed remotely')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'OK' }))
    expect((await host.response('a'))).toMatchObject({ ok: true, data: { dismissed: true } })
  })

  it('uses the three-way review for import-capable proposals and copies vault state on import', async () => {
    const vaultPlugin = plugin({ id: 'git-sync', name: 'Git Sync', capabilities: ['project:read', 'project:write', 'vault'] })
    vi.spyOn(api, 'vaultStatus').mockResolvedValue({ initialized: true, unlocked: true })
    const imported = vi.spyOn(api, 'importArchive').mockResolvedValue({ slug: 'imported-copy', rev: '1' })
    const copy = vi.spyOn(api, 'vaultCopy').mockResolvedValue(undefined)
    const { user } = await renderApp()
    vi.mocked(api.plugins).mockResolvedValue({ plugins: [vaultPlugin], errors: [] })
    await app.loadPlugins()
    await user.click(await screen.findByRole('button', { name: 'Git Sync' }))
    const iframe = await screen.findByTitle<HTMLIFrameElement>('Git Sync')
    const host = handshake(iframe, vaultPlugin)
    host.send({ type: 'propose', id: 'p', yaml: 'proposed yaml', allowNewProject: true })
    await screen.findByText('Review project changes')
    expect(screen.getByRole('button', { name: 'Overwrite this project' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Import as new project' })).toBeTruthy()
    expect(screen.getByText(/opens a separate imported copy/)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Import as new project' }))
    expect((await host.response('p'))).toMatchObject({ ok: true, data: { outcome: 'imported', slug: 'imported-copy' } })
    expect(imported).toHaveBeenCalledWith('proposed yaml')
    expect(copy).toHaveBeenCalledWith('git-sync', 'test', 'imported-copy')
    expect(app.slug).toBe('imported-copy')
  })

  it('keeps the ordinary two-button review when import as new is not allowed', async () => {
    const { user } = await renderApp()
    const iframe = await openPlugin(user)
    const host = handshake(iframe)
    host.send({ type: 'propose', id: 'p', yaml: 'proposed yaml' })
    await screen.findByText('Review project changes')
    expect(screen.getByRole('button', { name: 'Apply changes' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Import as new project' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Reject' }))
    expect((await host.response('p'))).toMatchObject({ ok: true, data: { outcome: 'rejected' } })
  })

  it('cleans up the session when the app unmounts the window', async () => {
    const removeListener = vi.spyOn(window, 'removeEventListener')
    const { user } = await renderApp()
    await openPlugin(user)
    expect(app.activePlugin).not.toBeNull()
    app.doc = null
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(app.activePlugin).toBeNull()
    expect(removeListener).toHaveBeenCalledWith('message', expect.any(Function))
  })
})
