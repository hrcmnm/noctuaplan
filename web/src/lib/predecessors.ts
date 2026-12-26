import { DEP_TYPES, type Dependency, type DepType } from './types'

const TOKEN = new RegExp(`^(\\d+(?:\\.\\d+)*\\.?)\\s*(${DEP_TYPES.join('|')})?\\s*(?:([+-])\\s*(\\d+)\\s*d?)?$`, 'i')

export interface Refs {
  /** Task ids in row order. */
  ids: string[]
  byWbs: Map<string, string>
}

/**
 * Parses "2, 3FS+2d, 4SS, 1.2FF-1d". A bare integer is a row number; a value
 * containing a dot is a WBS code ("2." is the top-level code 2).
 */
export function parsePredecessors(text: string, refs: Refs, self: string): Dependency[] {
  const deps: Dependency[] = []
  for (const token of text.split(/[,;]/).map((s) => s.trim())) {
    if (!token) continue
    const match = TOKEN.exec(token)
    if (!match) throw new Error(`Cannot read "${token}". Use e.g. 3, 3FS+2d, 4SS or 1.2FF-1d.`)
    const [, ref, type = 'FS', sign, days] = match
    const id = ref.includes('.') ? refs.byWbs.get(ref.replace(/\.$/, '')) : refs.ids[Number(ref) - 1]
    if (!id) throw new Error(`There is no task "${ref}".`)
    if (id === self) throw new Error('A task cannot depend on itself.')
    if (deps.some((d) => d.id === id)) throw new Error(`"${ref}" is listed twice.`)
    const lag = days ? Number(days) * (sign === '-' ? -1 : 1) : 0
    if (Math.abs(lag) > 10000) throw new Error(`The lag in "${token}" is too large.`)
    deps.push({ id, type: type.toUpperCase() as DepType, ...(lag && { lag }) })
  }
  return deps
}

export function formatPredecessors(deps: Dependency[] | undefined, rowOf: (id: string) => number | string | undefined): string {
  return (deps ?? [])
    .flatMap((d) => {
      const row = rowOf(d.id)
      if (row === undefined) return []
      const lag = d.lag ?? 0
      if (d.type === 'FS' && !lag) return [String(row)]
      return [`${row}${d.type}${lag ? `${lag > 0 ? '+' : ''}${lag}d` : ''}`]
    })
    .join(', ')
}
