import { describe, expect, it } from 'vitest'
import { streamNDJSON, type BackendEvent } from './ndjson'

function stream(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  })
}

describe('streamNDJSON', () => {
  it('parses events split across chunk boundaries', async () => {
    const events: BackendEvent[] = []
    await streamNDJSON(stream(['{"type":"prog', 'ress","message":"half"}\n{"type":"result","mes', 'sage":"done"}\n']), (event) => events.push(event))
    expect(events).toEqual([
      { type: 'progress', message: 'half' },
      { type: 'result', message: 'done' },
    ])
  })

  it('handles a terminal line without a newline and rejects malformed JSON', async () => {
    const events: BackendEvent[] = []
    await streamNDJSON(stream(['{"type":"error","message":"bad"}']), (event) => events.push(event))
    expect(events).toEqual([{ type: 'error', message: 'bad' }])
    await expect(streamNDJSON(stream(['not json\n']), () => {})).rejects.toThrow()
    await expect(streamNDJSON(stream(['{"type":"unknown"}\n']), () => {})).rejects.toThrow('malformed')
  })
})
