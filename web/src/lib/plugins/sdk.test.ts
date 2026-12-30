import { describe, expect, it, vi } from 'vitest'
import sdkSource from '../../../../internal/plugins/sdk.js?raw'

function harness() {
  const listeners = new Set<(event: unknown) => void>()
  const parent = { postMessage: vi.fn() }
  const documentObject = { documentElement: { dataset: {} as Record<string, string> } }
  const win = {
    noctuaplan: undefined as { connect: () => Promise<any> } | undefined,
    addEventListener: (_type: string, listener: (event: unknown) => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: (event: unknown) => void) => listeners.delete(listener),
  }
  new Function('window', 'parent', 'document', sdkSource)(win, parent, documentObject)
  const emit = (data: unknown, origin = 'https://noctuaplan.local') => {
    for (const listener of [...listeners]) listener({ source: parent, origin, data })
  }
  const init = async () => {
    const connecting = win.noctuaplan!.connect()
    emit({ noctuaplan: 1, type: 'init', plugin: 'plug', nonce: 'n', theme: 'dark', project: { slug: 'demo', yaml: 'old' } })
    return connecting
  }
  return { parent, emit, init, document: documentObject }
}

describe('plugin JavaScript SDK', () => {
  it('connects, replies to the init origin and updates project yaml only for proposals', async () => {
    const h = harness()
    const op = await h.init()
    expect(op.project).toEqual({ slug: 'demo', yaml: 'old' })
    expect(h.document.documentElement.dataset.theme).toBe('dark')
    expect(h.parent.postMessage).toHaveBeenCalledWith({ noctuaplan: 1, type: 'ready' }, '*')
    h.parent.postMessage.mockClear()

    const backend = op.backend('pull', { token: 'secret' })
    expect(h.parent.postMessage).toHaveBeenCalledWith(expect.objectContaining({ noctuaplan: 1, type: 'call', plugin: 'plug', nonce: 'n', action: 'pull' }), 'https://noctuaplan.local')
    h.emit({ noctuaplan: 1, type: 'response', id: '1', ok: true, data: { yaml: 'proposal', message: 'done' } })
    await expect(backend).resolves.toMatchObject({ yaml: 'proposal' })
    expect(op.project.yaml).toBe('old')

    const proposed = op.propose('proposal')
    h.emit({ noctuaplan: 1, type: 'response', id: '2', ok: true, data: { outcome: 'applied', yaml: 'fresh' } })
    await expect(proposed).resolves.toMatchObject({ outcome: 'applied' })
    expect(op.project.yaml).toBe('fresh')
  })

  it('rejects failed requests and adopts refreshed stale project yaml', async () => {
    const h = harness()
    const op = await h.init()
    const proposed = op.propose('proposal')
    h.emit({ noctuaplan: 1, type: 'response', id: '1', ok: false, error: 'stale', yaml: 'newest' })
    await expect(proposed).rejects.toThrow('stale')
    expect(op.project.yaml).toBe('newest')
  })
})
