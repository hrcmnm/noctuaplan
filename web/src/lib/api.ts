import type { Doc } from './types'
import type { PluginList } from './plugins/protocol'

export interface ProjectInfo {
  slug: string
  name: string
  rev: string
  modified: string
  error?: string
}

export interface Saved {
  slug: string
  rev: string
}

export interface Change {
  slug: string
  rev?: string
  deleted?: boolean
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

async function call<T>(method: string, url: string, body?: string, headers: Record<string, string> = {}, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, { method, body, headers: { 'X-NoctuaPlan': '1', ...headers }, signal })
  if (!res.ok) {
    const failure = await res.json().catch(() => ({}))
    throw new ApiError(res.status, failure.error ?? `${res.status} ${res.statusText}`)
  }
  return (res.status === 204 ? undefined : await res.json()) as T
}

const project = (slug: string) => `/api/projects/${encodeURIComponent(slug)}`

export const api = {
  list: () => call<ProjectInfo[]>('GET', '/api/projects'),
  get: (slug: string) => call<Saved & { document: Doc }>('GET', project(slug)),
  save: (slug: string, doc: Doc, rev: string) => call<Saved>('PUT', project(slug), JSON.stringify(doc), { 'If-Match': `"${rev}"` }),
  create: (request: { name?: string; from?: string; document?: Doc }) => call<Saved>('POST', '/api/projects', JSON.stringify(request)),
  importArchive: (text: string) => call<Saved>('POST', '/api/import', text),
  rename: (slug: string, name: string) => call<Saved>('POST', `${project(slug)}/rename`, JSON.stringify({ name })),
  remove: (slug: string) => call<void>('DELETE', project(slug)),
  exportUrl: (slug: string) => `${project(slug)}/export`,
  plugins: () => call<PluginList>('GET', '/api/plugins'),
  preview: (yaml: string, signal?: AbortSignal) => call<{ document: Doc }>('POST', '/api/preview', yaml, {}, signal),
  vaultStatus: () => call<{ initialized: boolean; unlocked: boolean; error?: string }>('GET', '/api/vault'),
  vaultUnlock: (password: string) => call<{ initialized: boolean; unlocked: boolean }>('POST', '/api/vault/unlock', JSON.stringify({ password })),
  vaultLock: () => call<{ initialized: boolean; unlocked: boolean }>('POST', '/api/vault/lock', '{}'),
  vaultReset: () => call<{ initialized: boolean; unlocked: boolean }>('POST', '/api/vault/reset', '{}'),
  vaultCopy: (plugin: string, from: string, to: string) => call<void>('POST', `/api/plugins/${encodeURIComponent(plugin)}/vault/copy`, JSON.stringify({ from, to })),
}
