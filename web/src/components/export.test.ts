import { cleanup, screen } from '@testing-library/svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderApp } from './test-app'

type PickerWindow = Window & { showSaveFilePicker?: unknown }

function picker() {
  const write = vi.fn().mockResolvedValue(undefined)
  const close = vi.fn().mockResolvedValue(undefined)
  const pick = vi.fn(async () => ({ createWritable: async () => ({ write, close }) }))
  Object.defineProperty(window, 'showSaveFilePicker', { value: pick, configurable: true })
  return { write, close, pick }
}

beforeEach(() => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    if (String(input).includes('/export')) return new Response('yaml: canonical', { status: 200 })
    return new Response('{}', { status: 404 })
  })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  delete (window as PickerWindow).showSaveFilePicker
})

describe('project export', () => {
  it('still exports canonical YAML', async () => {
    const { user } = await renderApp()
    const picked = picker()
    await user.click(screen.getByRole('button', { name: 'Export project' }))
    await user.click(screen.getByRole('button', { name: 'Export' }))
    expect(picked.pick).toHaveBeenCalledWith(expect.objectContaining({ suggestedName: 'test.yaml' }))
    expect(picked.write).toHaveBeenCalledWith('yaml: canonical')
  })

  it('still exports the HTML report', async () => {
    const { user } = await renderApp()
    const picked = picker()
    await user.click(screen.getByRole('button', { name: 'Export project' }))
    await user.click(screen.getByLabelText(/HTML report/))
    await user.click(screen.getByRole('button', { name: 'Export' }))
    expect(picked.pick).toHaveBeenCalledWith(expect.objectContaining({ suggestedName: 'test.html' }))
    expect(String(picked.write.mock.calls[0][0])).toContain('Design')
  })
})
