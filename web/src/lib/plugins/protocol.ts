export interface PluginInfo {
  id: string
  name: string
  version: string
  description: string
  entry: string
  capabilities: string[]
  backend: boolean
}

export interface PluginList {
  plugins: PluginInfo[]
  errors: { directory: string; error: string }[]
}

export interface Artifact {
  name: string
  mime: string
  content: string | ArrayBuffer
}

export type PluginMessage =
  | { type: 'ready' }
  | { type: 'call'; id: string; action: string; params: Record<string, unknown> }
  | { type: 'propose'; id: string; yaml: string; summary?: string; allowNewProject?: boolean }
  | { type: 'files'; id: string; files: Artifact[] }
  | { type: 'alert'; id: string; title: string; message: string }
  | { type: 'close'; message?: string }

export type ParsedMessage = { ok: true; message: PluginMessage } | { ok: false; error: string; fatal: boolean } | { ok: false; ignore: true }

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const text = (value: unknown) => typeof value === 'string'
const byteSize = (content: string | ArrayBuffer) => (typeof content === 'string' ? new TextEncoder().encode(content).byteLength : content.byteLength)
const mimePattern = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,63}$/
export const actionPattern = /^[a-z0-9][a-z0-9_-]{0,63}$/

function artifactNameError(name: unknown): string | null {
  if (!text(name) || name.length < 1 || name.length > 128) return 'Artifact names must be 1-128 characters.'
  if (/[/\\<>:"|?*]/.test(name) || [...name].some((c) => /\p{Cc}/u.test(c))) return `Artifact name "${name}" contains a forbidden character.`
  if (name.startsWith('.')) return `Artifact name "${name}" must not start with a dot.`
  if (name.endsWith('.') || name.endsWith(' ')) return `Artifact name "${name}" must not end with a dot or space.`
  return null
}

export function validateArtifacts(value: unknown): { artifacts?: Artifact[]; error?: string } {
  if (!Array.isArray(value) || value.length < 1 || value.length > 10) return { error: 'A plugin must offer between 1 and 10 files.' }
  const seen = new Set<string>()
  let total = 0
  const artifacts: Artifact[] = []
  for (const item of value) {
    if (!object(item)) return { error: 'An artifact is malformed.' }
    const nameError = artifactNameError(item.name)
    if (nameError) return { error: nameError }
    const name = item.name as string
    if (seen.has(name.toLowerCase())) return { error: `Duplicate artifact name "${name}".` }
    seen.add(name.toLowerCase())
    if (!text(item.mime) || !mimePattern.test(item.mime)) return { error: `Artifact "${name}" has an invalid MIME type.` }
    if (!text(item.content) && !(item.content instanceof ArrayBuffer)) return { error: `Artifact "${name}" has invalid content.` }
    const content = item.content as string | ArrayBuffer
    const size = byteSize(content)
    if (size > (10 << 20)) return { error: `Artifact "${name}" exceeds 10 MiB.` }
    total += size
    if (total > (20 << 20)) return { error: 'The offered files exceed 20 MiB in total.' }
    artifacts.push({ name, mime: item.mime as string, content })
  }
  return { artifacts }
}

function idOf(data: Record<string, unknown>): { id?: string; error?: string } {
  if (!text(data.id) || data.id.length < 1 || data.id.length > 64) return { error: 'A request id must be a string of 1-64 characters.' }
  return { id: data.id }
}

function messageText(value: unknown): { value?: string; error?: string } {
  if (value === undefined) return {}
  if (!text(value) || value.length > 500) return { error: 'A message or summary must be at most 500 characters.' }
  return { value }
}

/** Parses the plugin-to-host envelope. Unknown host traffic is ignored; malformed protocol traffic is fatal. */
export function parsePluginMessage(data: unknown, plugin: string, nonce: string | null, ready: boolean): ParsedMessage {
  if (!object(data) || data.noctuaplan !== 1 || !text(data.type)) return { ok: false, ignore: true }
  const type = data.type
  if (type === 'ready') {
    if (ready || nonce !== null) return { ok: false, ignore: true }
    return { ok: true, message: { type } }
  }
  if (nonce === null || data.plugin !== plugin || data.nonce !== nonce) return { ok: false, ignore: true }
  if (!['call', 'propose', 'files', 'alert', 'close'].includes(type)) return { ok: false, ignore: true }
  if (type === 'close') {
    const note = messageText(data.message)
    if (note.error) return { ok: false, error: note.error, fatal: true }
    return { ok: true, message: { type, ...(note.value !== undefined && { message: note.value }) } }
  }
  const request = idOf(data)
  if (request.error) return { ok: false, error: request.error, fatal: true }
  const id = request.id!
  if (type === 'call') {
    if (!text(data.action) || !actionPattern.test(data.action)) return { ok: false, error: 'A backend action name is malformed.', fatal: true }
    if (!object(data.params)) return { ok: false, error: 'Backend action params must be an object.', fatal: true }
    return { ok: true, message: { type, id, action: data.action, params: data.params } }
  }
  if (type === 'propose') {
    if (!text(data.yaml)) return { ok: false, error: 'A proposed project must be YAML text.', fatal: true }
    if (new TextEncoder().encode(data.yaml).byteLength > (10 << 20)) return { ok: false, error: 'A proposed project exceeds 10 MiB.', fatal: true }
    const note = messageText(data.summary)
    if (note.error) return { ok: false, error: note.error, fatal: true }
    return { ok: true, message: { type, id, yaml: data.yaml, ...(note.value !== undefined && { summary: note.value }), ...(data.allowNewProject === true && { allowNewProject: true }) } }
  }
  if (type === 'alert') {
    if (!text(data.title) || data.title.length < 1 || data.title.length > 120) return { ok: false, error: 'An alert title must be 1-120 characters.', fatal: true }
    if (!text(data.message) || data.message.length < 1 || data.message.length > 2000) return { ok: false, error: 'An alert message must be 1-2000 characters.', fatal: true }
    return { ok: true, message: { type, id, title: data.title, message: data.message } }
  }
  const checked = validateArtifacts(data.files)
  if (checked.error) return { ok: false, error: checked.error, fatal: true }
  return { ok: true, message: { type: 'files', id, files: checked.artifacts! } }
}

export function initMessage(plugin: PluginInfo, nonce: string, theme: 'light' | 'dark', project?: { slug: string; yaml: string }) {
  return {
    noctuaplan: 1,
    type: 'init',
    plugin: plugin.id,
    nonce,
    theme,
    ...(project && plugin.capabilities.includes('project:read') ? { project } : {}),
  }
}

export function capabilityError(plugin: PluginInfo, type: 'call' | 'propose' | 'files' | 'alert'): string | null {
  if (type === 'call' && !plugin.backend) return 'This plugin does not have a backend.'
  if (type === 'propose' && !plugin.capabilities.includes('project:write')) return 'This plugin does not have permission to propose project changes.'
  if (type === 'files' && !plugin.capabilities.includes('files')) return 'This plugin does not have permission to offer files.'
  return null
}
