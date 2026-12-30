// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { saveFile } from './save'

type Picker = (options?: { suggestedName?: string; types?: unknown[] }) => Promise<{
  createWritable(): Promise<{ write(data: string | Blob): Promise<void>; close(): Promise<void> }>
}>

const target = window as unknown as { showSaveFilePicker?: Picker }

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  delete target.showSaveFilePicker
})

describe('saveFile', () => {
  it('asks where to save and writes the file', async () => {
    const write = vi.fn().mockResolvedValue(undefined)
    const close = vi.fn().mockResolvedValue(undefined)
    const picker = vi.fn(async () => ({ createWritable: async () => ({ write, close }) }))
    target.showSaveFilePicker = picker as unknown as Picker
    await saveFile({
      name: 'plan.html',
      mime: 'text/html',
      description: 'HTML report',
      extensions: ['.html'],
      content: async () => '<h1>Hi</h1>',
    })
    expect(picker).toHaveBeenCalledWith({
      suggestedName: 'plan.html',
      types: [{ description: 'HTML report', accept: { 'text/html': ['.html'] } }],
    })
    expect(write).toHaveBeenCalledWith('<h1>Hi</h1>')
    expect(close).toHaveBeenCalled()
  })

  it('writes binary blobs unchanged', async () => {
    const write = vi.fn().mockResolvedValue(undefined)
    const close = vi.fn().mockResolvedValue(undefined)
    target.showSaveFilePicker = vi.fn(async () => ({ createWritable: async () => ({ write, close }) })) as unknown as Picker
    const blob = new Blob([new Uint8Array([1, 2, 3])], { type: 'application/octet-stream' })
    await saveFile({ name: 'out.bin', mime: 'application/octet-stream', content: () => blob })
    expect(write).toHaveBeenCalledWith(blob)
  })

  it('does nothing when the user cancels the save dialog', async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click')
    const content = vi.fn(() => 'data')
    target.showSaveFilePicker = vi.fn(async () => {
      throw new DOMException('cancelled', 'AbortError')
    }) as unknown as Picker
    await saveFile({ name: 'plan.yaml', mime: 'text/yaml', content })
    expect(content).not.toHaveBeenCalled()
    expect(click).not.toHaveBeenCalled()
  })

  it('falls back to a download when the browser has no save picker', async () => {
    vi.useFakeTimers()
    let anchor: HTMLAnchorElement | undefined
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      anchor = this
    })
    const create = vi.fn(() => 'blob:test')
    const revoke = vi.fn()
    Object.defineProperty(URL, 'createObjectURL', { value: create, configurable: true })
    Object.defineProperty(URL, 'revokeObjectURL', { value: revoke, configurable: true })
    await saveFile({ name: 'plan.yaml', mime: 'text/yaml', content: () => 'a: 1' })
    expect(create).toHaveBeenCalledWith(expect.any(Blob))
    expect(anchor?.download).toBe('plan.yaml')
    expect(anchor?.getAttribute('href')).toBe('blob:test')
    vi.runAllTimers()
    expect(revoke).toHaveBeenCalledWith('blob:test')
  })
})
