import { capabilityError, initMessage, parsePluginMessage, type Artifact, type PluginInfo } from './protocol'

export type SessionEvent = { type: 'close'; message?: string } | { type: 'failed'; message: string }
export type Progress = (message: string, percent?: number) => void

type PluginRequest =
  | { type: 'call'; id: string; action: string; params: Record<string, unknown> }
  | { type: 'propose'; id: string; yaml: string; summary?: string; allowNewProject?: boolean }
  | { type: 'files'; id: string; files: Artifact[] }
  | { type: 'alert'; id: string; title: string; message: string }

export interface SessionOptions {
  plugin: PluginInfo
  iframe: HTMLIFrameElement
  theme: 'light' | 'dark'
  project?: { slug: string; yaml: string }
  onEvent: (event: SessionEvent) => void
  onCall: (action: string, params: Record<string, unknown>, progress: Progress, signal: AbortSignal) => Promise<unknown>
  onPropose: (yaml: string, summary: string | undefined, allowNewProject: boolean, signal: AbortSignal) => Promise<unknown>
  onFiles: (files: Artifact[]) => Promise<unknown>
  onAlert: (title: string, message: string) => Promise<unknown>
  handshakeTimeout?: number
  events?: Pick<Window, 'addEventListener' | 'removeEventListener'>
}

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e))

export class PluginSession {
  readonly nonce: string
  private ready = false
  private ended = false
  private handshake: ReturnType<typeof setTimeout>
  private listener = (event: MessageEvent) => this.receive(event)
  private events: Pick<Window, 'addEventListener' | 'removeEventListener'>
  private abort = new AbortController()
  private pending = new Set<string>()

  constructor(private options: SessionOptions) {
    this.events = options.events ?? window
    const bytes = new Uint8Array(16)
    crypto.getRandomValues(bytes)
    this.nonce = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')
    this.handshake = setTimeout(() => this.fail('The plugin did not start within 10 seconds. Close it and try again, or reinstall the plugin.'), options.handshakeTimeout ?? 10_000)
    this.events.addEventListener('message', this.listener)
  }

  get signal(): AbortSignal {
    return this.abort.signal
  }

  receive(event: MessageEvent) {
    if (this.ended) return
    if (event.source !== this.options.iframe.contentWindow || event.origin !== 'null') return
    const parsed = parsePluginMessage(event.data, this.options.plugin.id, this.ready ? this.nonce : null, this.ready)
    if ('ignore' in parsed) return
    if (!parsed.ok) {
      this.fail(`The plugin sent an invalid message: ${parsed.error}`)
      return
    }
    const message = parsed.message
    if (message.type === 'ready') {
      clearTimeout(this.handshake)
      this.ready = true
      const project = this.options.project && this.options.plugin.capabilities.includes('project:read') ? this.options.project : undefined
      this.options.iframe.contentWindow?.postMessage(initMessage(this.options.plugin, this.nonce, this.options.theme, project), '*')
      return
    }
    if (!this.ready) return
    if (message.type === 'close') {
      this.finish({ type: 'close', ...(message.message !== undefined && { message: message.message }) })
      return
    }
    this.request(message)
  }

  private request(message: PluginRequest) {
    if (this.pending.has(message.id)) {
      this.respond(message.id, false, 'The plugin reused a request id.')
      return
    }
    const refusal = capabilityError(this.options.plugin, message.type)
    if (refusal) {
      this.respond(message.id, false, refusal)
      return
    }
    this.pending.add(message.id)
    const progress: Progress = (text, percent) => this.post({ type: 'progress', id: message.id, message: text, ...(percent !== undefined && { percent }) })
    let work: Promise<unknown>
    if (message.type === 'call') work = this.options.onCall(message.action, message.params, progress, this.abort.signal)
    else if (message.type === 'propose') work = this.options.onPropose(message.yaml, message.summary, message.allowNewProject === true, this.abort.signal)
    else if (message.type === 'alert') work = this.options.onAlert(message.title, message.message)
    else work = this.options.onFiles(message.files)
    void work.then(
      (data) => {
        this.pending.delete(message.id)
        this.post({ type: 'response', id: message.id, ok: true, data: data ?? {} })
      },
      (error) => {
        if (this.ended) return
        this.pending.delete(message.id)
        const yaml = error && typeof error === 'object' && typeof (error as { yaml?: unknown }).yaml === 'string' ? { yaml: (error as { yaml: string }).yaml } : {}
        const code = error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string' ? { code: (error as { code: string }).code } : {}
        const data = error && typeof error === 'object' && 'data' in error ? { data: (error as { data?: unknown }).data } : {}
        this.post({ type: 'response', id: message.id, ok: false, error: messageOf(error), ...yaml, ...code, ...data })
      },
    )
  }

  private respond(id: string, ok: boolean, error: string) {
    this.post({ type: 'response', id, ok, error })
  }

  private post(message: Record<string, unknown>) {
    if (!this.ready || this.ended) return
    this.options.iframe.contentWindow?.postMessage({ noctuaplan: 1, ...message }, '*')
  }

  navigation() {
    this.fail('The plugin frame navigated or reloaded, so the run was ended. Start it again.')
  }

  dispose() {
    if (this.ended) return
    this.ended = true
    clearTimeout(this.handshake)
    this.abort.abort()
    this.events.removeEventListener('message', this.listener)
  }

  private fail(message: string) {
    this.finish({ type: 'failed', message })
  }

  private finish(event: SessionEvent) {
    if (this.ended) return
    this.ended = true
    clearTimeout(this.handshake)
    this.abort.abort()
    this.events.removeEventListener('message', this.listener)
    this.options.onEvent(event)
  }
}
