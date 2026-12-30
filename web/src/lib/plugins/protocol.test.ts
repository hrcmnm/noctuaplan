import { describe, expect, it } from 'vitest'
import { capabilityError, initMessage, parsePluginMessage, validateArtifacts, type Artifact, type PluginInfo } from './protocol'

const plugin: PluginInfo = {
  id: 'plug',
  name: 'Plug',
  version: '1.0.0',
  description: 'Test plugin',
  entry: 'index.html',
  capabilities: ['project:read', 'project:write', 'files'],
  backend: true,
}
const parse = (data: unknown, nonce: string | null = 'n', ready = true) => parsePluginMessage(data, 'plug', nonce, ready)
const artifact = (over: Partial<Artifact>): unknown => ({ name: 'a.txt', mime: 'text/plain', content: 'a', ...over })

describe('plugin protocol', () => {
  it('accepts ready only before the nonce exists', () => {
    expect(parsePluginMessage({ noctuaplan: 1, type: 'ready', unrelated: true }, 'plug', null, false)).toEqual({ ok: true, message: { type: 'ready' } })
    expect(parse({ noctuaplan: 1, type: 'ready' }, 'n', true)).toMatchObject({ ignore: true })
  })

  it('ignores foreign envelopes and wrong plugin or nonce traffic', () => {
    expect(parse(null)).toMatchObject({ ignore: true })
    expect(parse({ noctuaplan: 2, type: 'close' })).toMatchObject({ ignore: true })
    expect(parse({ noctuaplan: 1, type: 'close', plugin: 'other', nonce: 'n' })).toMatchObject({ ignore: true })
    expect(parse({ noctuaplan: 1, type: 'close', plugin: 'plug', nonce: 'wrong' })).toMatchObject({ ignore: true })
    expect(parse({ noctuaplan: 1, type: 'bogus', plugin: 'plug', nonce: 'n' })).toMatchObject({ ignore: true })
  })

  it('parses call requests and rejects malformed action, params and ids', () => {
    expect(parse({ noctuaplan: 1, type: 'call', plugin: 'plug', nonce: 'n', id: '1', action: 'pull', params: { x: 1 } })).toEqual({
      ok: true,
      message: { type: 'call', id: '1', action: 'pull', params: { x: 1 } },
    })
    for (const data of [
      { action: 'Bad' },
      { action: '' },
      { params: [] },
      { id: '' },
      { id: 'x'.repeat(65) },
    ]) {
      expect(parse({ noctuaplan: 1, type: 'call', plugin: 'plug', nonce: 'n', id: '1', action: 'pull', params: {}, ...data })).toMatchObject({ ok: false, fatal: true })
    }
  })

  it('parses proposals and enforces YAML and summary limits', () => {
    expect(parse({ noctuaplan: 1, type: 'propose', plugin: 'plug', nonce: 'n', id: 'p', yaml: 'schema_version: 1', summary: 'summary' })).toEqual({
      ok: true,
      message: { type: 'propose', id: 'p', yaml: 'schema_version: 1', summary: 'summary' },
    })
    expect(parse({ noctuaplan: 1, type: 'propose', plugin: 'plug', nonce: 'n', id: 'p', yaml: 1 })).toMatchObject({ ok: false, fatal: true })
    expect(parse({ noctuaplan: 1, type: 'propose', plugin: 'plug', nonce: 'n', id: 'p', yaml: 'x', summary: 'x'.repeat(501) })).toMatchObject({ ok: false, fatal: true })
    expect(parse({ noctuaplan: 1, type: 'propose', plugin: 'plug', nonce: 'n', id: 'p', yaml: 'x'.repeat((10 << 20) + 1) })).toMatchObject({ ok: false, fatal: true })
  })

  it('parses file offers and close messages', () => {
    expect(parse({ noctuaplan: 1, type: 'files', plugin: 'plug', nonce: 'n', id: 'f', files: [artifact({})] })).toMatchObject({ ok: true })
    expect(parse({ noctuaplan: 1, type: 'close', plugin: 'plug', nonce: 'n', message: 'done' })).toEqual({ ok: true, message: { type: 'close', message: 'done' } })
    expect(parse({ noctuaplan: 1, type: 'close', plugin: 'plug', nonce: 'n', message: 'x'.repeat(501) })).toMatchObject({ ok: false, fatal: true })
  })

  it('init carries project YAML only for project readers', () => {
    expect(initMessage(plugin, 'n', 'dark', { slug: 's', yaml: 'y' })).toMatchObject({ project: { slug: 's', yaml: 'y' }, theme: 'dark' })
    expect(initMessage({ ...plugin, capabilities: [] }, 'n', 'dark', { slug: 's', yaml: 'y' })).not.toHaveProperty('project')
  })

  it('reports capability refusals without treating them as malformed', () => {
    expect(capabilityError({ ...plugin, backend: false }, 'call')).toContain('backend')
    expect(capabilityError({ ...plugin, capabilities: ['project:read'] }, 'propose')).toContain('propose')
    expect(capabilityError({ ...plugin, capabilities: [] }, 'files')).toContain('files')
    expect(capabilityError(plugin, 'call')).toBeNull()
  })
})

describe('artifact validation', () => {
  it('accepts string and binary content', () => {
    expect(validateArtifacts([artifact({})]).artifacts).toHaveLength(1)
    expect(validateArtifacts([artifact({ content: new ArrayBuffer(3) })]).artifacts).toHaveLength(1)
  })

  it('rejects empty and oversized collections', () => {
    expect(validateArtifacts([]).error).toContain('between 1 and 10')
    expect(validateArtifacts(Array.from({ length: 11 }, (_, i) => artifact({ name: `${i}.txt` }))).error).toContain('between 1 and 10')
  })

  it.each([
    ['', '1-128'],
    ['x'.repeat(129), '1-128'],
    ['a/b', 'forbidden'],
    ['a\\b', 'forbidden'],
    ['.hidden', 'start with a dot'],
    ['bad.', 'end with'],
    ['bad ', 'end with'],
    ['bad\u0001', 'forbidden'],
  ])('rejects bad name %s', (name, text) => {
    expect(validateArtifacts([artifact({ name })]).error).toContain(text)
  })

  it('rejects duplicates, bad MIME and oversize content', () => {
    expect(validateArtifacts([artifact({ name: 'A.txt' }), artifact({ name: 'a.txt' })]).error).toContain('Duplicate')
    expect(validateArtifacts([artifact({ mime: 'bad' })]).error).toContain('MIME')
    expect(validateArtifacts([artifact({ content: new ArrayBuffer((10 << 20) + 1) })]).error).toContain('10 MiB')
    expect(validateArtifacts([artifact({ content: new ArrayBuffer(10 << 20) }), artifact({ content: new ArrayBuffer(10 << 20), name: 'b.bin' }), artifact({ content: 'x', name: 'c.bin' })]).error).toContain('20 MiB')
  })
})
