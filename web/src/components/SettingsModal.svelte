<script lang="ts">
  import { app } from '../lib/app.svelte'
  import { isISODate } from '../lib/calendar'
  import { newId } from '../lib/tree'
  import { COLUMN_TYPES, WEEKDAYS, type ColumnType, type CustomColumn, type Doc } from '../lib/types'
  import Icon from './Icon.svelte'

  const project = app.doc!.project
  let element = $state<HTMLDialogElement>()
  let description = $state(project.description ?? '')
  let start = $state(project.start_date)
  let currency = $state(project.currency)
  let workdays = $state([...project.calendar.workdays])
  let holidays = $state((project.calendar.holidays ?? []).map((h) => `${h.date}${h.name ? ` ${h.name}` : ''}`).join('\n'))
  let columns = $state((project.columns ?? []).map((c) => ({ key: c.id, id: c.id, name: c.name, type: c.type, options: (c.options ?? []).join(', ') })))
  let error = $state('')

  $effect(() => element?.showModal())

  function close() {
    element?.close()
    app.settingsOpen = false
  }

  const columnId = (name: string, taken: Set<string>) => {
    const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) || 'column'
    let id = base
    for (let i = 2; taken.has(id); i++) id = `${base}_${i}`
    return id
  }

  const fits = (type: ColumnType, value: unknown) =>
    type === 'checkbox' ? typeof value === 'boolean' : type === 'number' ? typeof value === 'number' : type === 'date' ? typeof value === 'string' && isISODate(value) : typeof value === 'string'

  function save(e: Event) {
    e.preventDefault()
    error = ''
    const days = holidays.split('\n').map((l) => l.trim()).filter(Boolean)
    const bad = days.find((l) => !isISODate(l.split(/\s+/)[0]))
    if (bad) return void (error = `Holiday "${bad}" must start with a YYYY-MM-DD date.`)
    if (!workdays.length) return void (error = 'Pick at least one working day.')
    if (!isISODate(start)) return void (error = 'Enter a project start date.')
    if (columns.some((c) => !c.name.trim())) return void (error = 'Every custom column needs a name.')

    const taken = new Set(columns.map((c) => c.id).filter(Boolean))
    const next: CustomColumn[] = columns.map((c) => {
      const id = c.id || columnId(c.name, taken)
      taken.add(id)
      const options = [...new Set(c.options.split(',').map((o) => o.trim()).filter(Boolean))]
      return { id, name: c.name.trim(), type: c.type, ...(c.type === 'dropdown' && options.length && { options }) }
    })

    app.mutate((d: Doc) => {
      const p = d.project
      if (description.trim()) p.description = description.trim()
      else delete p.description
      p.start_date = start
      p.currency = currency.trim()
      p.calendar.workdays = WEEKDAYS.filter((w) => workdays.includes(w))
      const list = days.map((l) => {
        const [date, ...name] = l.split(/\s+/)
        return { date, ...(name.length && { name: name.join(' ') }) }
      })
      if (list.length) p.calendar.holidays = list.sort((a, b) => a.date.localeCompare(b.date)).filter((h, i, all) => h.date !== all[i - 1]?.date)
      else delete p.calendar.holidays
      if (next.length) p.columns = next
      else delete p.columns
      // Drop values whose column was removed or no longer accepts them.
      for (const t of d.tasks) {
        if (!t.custom) continue
        for (const [key, value] of Object.entries(t.custom)) {
          const column = next.find((c) => c.id === key)
          if (!column || !fits(column.type, value)) delete t.custom[key]
        }
        if (!Object.keys(t.custom).length) delete t.custom
      }
    })
    close()
  }
</script>

<dialog class="wide" bind:this={element} oncancel={(e) => (e.preventDefault(), close())}>
  <form onsubmit={save}>
    <h2>Project settings</h2>
    <label>Description <input bind:value={description} /></label>
    <div class="pair">
      <label>Start date <input type="date" bind:value={start} required /></label>
      <label>Currency symbol <input bind:value={currency} maxlength="6" /></label>
    </div>
    <fieldset>
      <legend>Working days</legend>
      {#each WEEKDAYS as day (day)}
        <label class="check"><input type="checkbox" value={day} bind:group={workdays} /> {day[0].toUpperCase() + day.slice(1)}</label>
      {/each}
    </fieldset>
    <label>Holidays and non-working days, one per line: date, then an optional name
      <textarea rows="5" bind:value={holidays} placeholder="2027-01-01 New Year's Day"></textarea>
    </label>
    <fieldset>
      <legend>Custom columns</legend>
      {#each columns as column, i (column.key)}
        <div class="column">
          <input bind:value={column.name} placeholder="Column name" aria-label="Column name" />
          <select bind:value={column.type} aria-label="Column type">
            {#each COLUMN_TYPES as type (type)}<option value={type}>{type[0].toUpperCase() + type.slice(1)}</option>{/each}
          </select>
          <input bind:value={column.options} disabled={column.type !== 'dropdown'} placeholder="Options, comma separated" aria-label="Dropdown options" />
          <button type="button" class="icon" aria-label="Remove column" onclick={() => columns.splice(i, 1)}><Icon name="trash" /></button>
        </div>
      {/each}
      <button type="button" onclick={() => columns.push({ key: newId(), id: '', name: '', type: 'text', options: '' })}><Icon name="plus" /> Add column</button>
    </fieldset>
    {#if error}<p class="error" role="alert">{error}</p>{/if}
    <div class="actions">
      <button type="button" onclick={close}>Cancel</button>
      <button type="submit" class="primary">Save</button>
    </div>
  </form>
</dialog>

<style>
  label { display: flex; flex-direction: column; gap: 4px; margin-bottom: 12px; }
  .pair { display: flex; gap: 12px; }
  .pair label { flex: 1; }
  fieldset { border: 1px solid var(--line); border-radius: 6px; margin: 0 0 12px; }
  .check { display: inline-flex; flex-direction: row; align-items: center; margin: 0 12px 0 0; }
  .column { display: flex; gap: 6px; margin-bottom: 6px; }
  .column input { flex: 1; min-width: 0; }
  textarea { font-family: ui-monospace, monospace; }
  .error { color: var(--critical); }
</style>
