import type { Doc } from './types'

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

async function call<T>(method: string, url: string, body?: string, headers: Record<string, string> = {}): Promise<T> {
  const res = await fetch(url, { method, body, headers: { 'X-NoctuaPlan': '1', ...headers } })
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
  exportUrl: (slug: string, format: 'json' | 'yaml') => `${project(slug)}/export?format=${format}`,
}
