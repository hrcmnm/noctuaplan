import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PluginInfo } from './protocol'
import { PluginSession, type SessionEvent, type SessionOptions } from './session'

const plugin: PluginInfo = {
  id: 'plug',
  name: 'Plug',
  version: '1.0.0',
  description: 'Test',
  entry: 'index.html',
  capabilities: ['project:read', 'project:write', 'files'],
  backend: true,
}

function harness(options: Partial<SessionOptions> = {}) {
  const listeners = new Set<(event: Event) => void>()
  const eventsTarget = {
    addEventListener: (_type: string, listener: (event: Event) => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: (event: Event) => void) => listeners.delete(listener),
  } as Pick<Window, 'addEventListener' | 'removeEventListener'>
  const contentWindow = { postMessage: vi.fn() }
  const iframe = { contentWindow } as unknown as HTMLIFrameElement
  const events: SessionEvent[] = []
  const session = new PluginSession({
    plugin,
    iframe,
    theme: 'dark',
    project: { slug: 'demo', yaml: 'yaml' },
    onEvent: (e) => events.push(e),
    onCall: vi.fn(async () => ({})),
    onPropose: vi.fn(async () => ({})),
    onFiles: vi.fn(async () => ({})),
    onAlert: vi.fn(async () => ({})),
    events: eventsTarget,
    ...options,
  })
  const emit = (data: unknown, source: unknown = contentWindow, origin = 'null') => {
    for (const listener of listeners) listener({ data, source, origin } as MessageEvent)
  }
  const ready = () => emit({ noctuaplan: 1, type: 'ready' })
  const message = (type: string, extra: object = {}) => emit({ noctuaplan: 1, type, plugin: 'plug', nonce: session.nonce, ...extra })
  const posts = () => contentWindow.postMessage.mock.calls.map(([data]) => data)
  return { session, iframe, contentWindow, events, emit, ready, message, listeners, posts, options }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('PluginSession', () => {
  it('waits for ready, then posts init once with nonce, theme and project', () => {
    const h = harness()
    h.ready()
    expect(h.posts()).toHaveLength(1)
    expect(h.posts()[0]).toMatchObject({ noctuaplan: 1, type: 'init', plugin: 'plug', nonce: h.session.nonce, theme: 'dark', project: { slug: 'demo', yaml: 'yaml' } })
    h.ready()
    expect(h.posts()).toHaveLength(1)
  })

  it('omits project for plugins without project:read', () => {
    const h = harness({ plugin: { ...plugin, capabilities: ['files'] } })
    h.ready()
    expect(h.posts()[0]).not.toHaveProperty('project')
  })

  it('ignores wrong source and wrong origin', () => {
    const h = harness()
    h.ready()
    h.emit({ noctuaplan: 1, type: 'close', plugin: 'plug', nonce: h.session.nonce }, {}, 'null')
    h.emit({ noctuaplan: 1, type: 'close', plugin: 'plug', nonce: h.session.nonce }, h.contentWindow, 'http://localhost')
    expect(h.events).toEqual([])
    h.message('close')
    expect(h.events).toEqual([{ type: 'close' }])
  })

  it('runs backend calls, forwards progress and resolves their responses', async () => {
    const onCall = vi.fn(async (_action: string, _params: Record<string, unknown>, progress: (message: string, percent?: number) => void) => {
      progress('half', 50)
      return { yaml: 'next', data: { count: 1 }, message: 'done' }
    })
    const h = harness({ onCall })
    h.ready()
    h.message('call', { id: '1', action: 'pull', params: { url: 'http://tracker' } })
    await vi.waitFor(() => expect(h.posts().at(-1)).toMatchObject({ type: 'response', id: '1', ok: true }))
    expect(onCall).toHaveBeenCalledWith('pull', { url: 'http://tracker' }, expect.any(Function), expect.any(AbortSignal))
    expect(h.posts()).toContainEqual(expect.objectContaining({ type: 'progress', id: '1', message: 'half', percent: 50 }))
    expect(h.posts().at(-1).data).toEqual({ yaml: 'next', data: { count: 1 }, message: 'done' })
    expect(h.events).toEqual([])
  })

  it('returns ok:false with yaml when a proposal handler rejects', async () => {
    const error = new Error('stale') as Error & { yaml?: string }
    error.yaml = 'fresh'
    const h = harness({ onPropose: vi.fn(async () => Promise.reject(error)) })
    h.ready()
    h.message('propose', { id: 'p', yaml: 'yaml' })
    await vi.waitFor(() => expect(h.posts().at(-1)).toMatchObject({ type: 'response', id: 'p', ok: false, error: 'stale', yaml: 'fresh' }))
    expect(h.events).toEqual([])
  })

  it('accepts file offers without ending the run', async () => {
    const onFiles = vi.fn(async () => ({ accepted: 1 }))
    const h = harness({ onFiles })
    h.ready()
    h.message('files', { id: 'f', files: [{ name: 'a.txt', mime: 'text/plain', content: 'a' }] })
    await vi.waitFor(() => expect(h.posts().at(-1)).toMatchObject({ type: 'response', id: 'f', ok: true, data: { accepted: 1 } }))
    expect(onFiles).toHaveBeenCalledWith([{ name: 'a.txt', mime: 'text/plain', content: 'a' }])
    expect(h.events).toEqual([])
  })

  it('rejects capability violations without killing the run', async () => {
    const limited = { ...plugin, capabilities: ['project:read'], backend: false }
    const h = harness({ plugin: limited })
    h.ready()
    h.message('call', { id: 'c', action: 'pull', params: {} })
    h.message('propose', { id: 'p', yaml: 'yaml' })
    h.message('files', { id: 'f', files: [{ name: 'a.txt', mime: 'text/plain', content: 'a' }] })
    await vi.waitFor(() => expect(h.posts()).toHaveLength(4))
    expect(h.posts().slice(1).every((post) => post.ok === false)).toBe(true)
    expect(h.events).toEqual([])
    expect(h.listeners.size).toBe(1)
  })

  it('fails malformed messages and removes listeners', () => {
    const h = harness()
    h.ready()
    h.message('files', { id: 'f', files: [] })
    expect(h.events[0]).toMatchObject({ type: 'failed' })
    expect((h.events[0] as { message: string }).message).toContain('invalid message')
    expect(h.listeners.size).toBe(0)
  })

  it('rejects duplicate request ids without killing the run', async () => {
    let release!: (value: unknown) => void
    const onCall = vi.fn(() => new Promise((resolve) => (release = resolve)))
    const h = harness({ onCall })
    h.ready()
    h.message('call', { id: 'same', action: 'pull', params: {} })
    h.message('call', { id: 'same', action: 'pull', params: {} })
    await vi.waitFor(() => expect(h.posts()).toHaveLength(2))
    expect(h.posts()[1]).toMatchObject({ type: 'response', id: 'same', ok: false, error: expect.stringContaining('reused') })
    release({})
    await vi.waitFor(() => expect(h.posts()).toHaveLength(3))
    expect(h.events).toEqual([])
  })

  it('times out a missing handshake', () => {
    vi.useFakeTimers()
    const h = harness({ handshakeTimeout: 10 })
    vi.advanceTimersByTime(10)
    expect(h.events[0]).toMatchObject({ type: 'failed', message: expect.stringContaining('did not start') })
  })

  it('aborts in-flight work when closed or disposed', async () => {
    let signal: AbortSignal | undefined
    const h = harness({ onCall: vi.fn((_a, _p, _progress, s) => ((signal = s), new Promise(() => {}))) })
    h.ready()
    h.message('call', { id: 'c', action: 'pull', params: {} })
    expect(signal?.aborted).toBe(false)
    h.message('close')
    expect(signal?.aborted).toBe(true)
    expect(h.events).toEqual([{ type: 'close' }])
  })

  it('treats navigation as terminal and dispose is silent', () => {
    vi.useFakeTimers()
    const h = harness()
    h.session.navigation()
    expect(h.events[0]).toMatchObject({ type: 'failed', message: expect.stringContaining('navigated') })
    const quiet = harness()
    quiet.session.dispose()
    vi.advanceTimersByTime(20_000)
    expect(quiet.events).toEqual([])
    expect(quiet.listeners.size).toBe(0)
  })
})
