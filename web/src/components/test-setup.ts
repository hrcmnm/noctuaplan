// Browser APIs that jsdom lacks.
import { vi } from 'vitest'

class ResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

class EventSource {
  onmessage: unknown = null
  onopen: unknown = null
  close() {}
}

vi.stubGlobal('ResizeObserver', ResizeObserver)
vi.stubGlobal('EventSource', EventSource)
vi.stubGlobal('matchMedia', (media: string) => ({ media, matches: false, addEventListener() {}, removeEventListener() {} }))

HTMLDialogElement.prototype.showModal = function () {
  this.open = true
}
HTMLDialogElement.prototype.close = function () {
  this.open = false
}
