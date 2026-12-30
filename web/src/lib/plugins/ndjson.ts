export interface BackendEvent {
  type: 'progress' | 'result' | 'error'
  message?: string
  percent?: number
  yaml?: string
  data?: unknown
  code?: string
  state?: unknown
}

/** Parses an NDJSON response, including event boundaries split across chunks. */
export async function streamNDJSON(body: ReadableStream<Uint8Array>, onEvent: (event: BackendEvent) => void): Promise<void> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  const emit = (line: string) => {
    if (!line.trim()) return
    const event = JSON.parse(line) as BackendEvent
    if (!event || typeof event !== 'object' || !['progress', 'result', 'error'].includes(event.type)) throw new Error('The backend stream contained a malformed event.')
    onEvent(event)
  }
  for (;;) {
    const { done, value } = await reader.read()
    buffer += decoder.decode(value, { stream: !done })
    let at = buffer.indexOf('\n')
    while (at >= 0) {
      emit(buffer.slice(0, at))
      buffer = buffer.slice(at + 1)
      at = buffer.indexOf('\n')
    }
    if (done) break
  }
  emit(buffer)
}
