<script lang="ts">
  import type { FormatValue, FormattedDiff, TaskDetails, TaskSection } from '../lib/plugins/format'

  let {
    summary,
    formatted,
    applying,
    onReject,
    onApply,
    onImport,
    allowNewProject = false,
  }: {
    summary?: string
    formatted: FormattedDiff
    applying: boolean
    onReject: () => void
    onApply: () => void
    onImport: () => void
    allowNewProject?: boolean
  } = $props()

  const taskWord = (count: number) => (count === 1 ? 'task' : 'tasks')
</script>

{#snippet valueBlock(value: FormatValue)}
  {#if value.long}
    <details class="long-value">
      <summary>Show text ({value.text.length} characters)</summary>
      <div>{value.text}</div>
    </details>
  {:else}
    <span>{value.text}</span>
  {/if}
{/snippet}

{#snippet changeLines(lines: { label: string; before: FormatValue; after: FormatValue }[])}
  {#each lines as line, index (line.label + index)}
    <div class="change-line">
      <span class="field">{line.label}</span>
      <span class="value before">{@render valueBlock(line.before)}</span>
      <span class="arrow">→</span>
      <span class="value">{@render valueBlock(line.after)}</span>
    </div>
  {/each}
{/snippet}

{#snippet taskEntries(section: TaskSection<TaskDetails>, kind: 'added' | 'removed')}
  <section class="diff-section" data-kind={kind}>
    <h4>{section.title}</h4>
    {#each section.entries as entry (entry.id)}
      <article class="task-entry" class:removed-entry={kind === 'removed'}>
        <h5>{entry.name}</h5>
        <dl>
          {#each entry.lines as line, index (line.label + index)}
            <div>
              <dt>{line.label}</dt>
              <dd>{@render valueBlock(line.value)}</dd>
            </div>
          {/each}
        </dl>
      </article>
    {/each}
    {#if section.hidden}<p class="muted">and {section.hidden} more</p>{/if}
  </section>
{/snippet}

<section class="review" aria-label="Review proposed project changes">
  <h3>Review project changes</h3>
  {#if summary}
    <div class="plugin-summary"><strong>Plugin summary</strong><p>{summary}</p></div>
  {/if}
  <p class="counts">
    {formatted.added.total} added {taskWord(formatted.added.total)} · {formatted.removed.total} removed {taskWord(formatted.removed.total)} · {formatted.changed.total} changed {taskWord(formatted.changed.total)}
  </p>

  <div class="review-content">
    {#if formatted.project.length}
      <section class="diff-section" data-kind="project">
        <h4>Project settings</h4>
        {@render changeLines(formatted.project)}
      </section>
    {/if}
    {#if formatted.added.total}{@render taskEntries(formatted.added, 'added')}{/if}
    {#if formatted.removed.total}{@render taskEntries(formatted.removed, 'removed')}{/if}
    {#if formatted.changed.total}
      <section class="diff-section" data-kind="changed">
        <h4>{formatted.changed.title}</h4>
        {#each formatted.changed.entries as entry (entry.id)}
          <article class="task-entry">
            <h5>{entry.name}</h5>
            {@render changeLines(entry.lines)}
          </article>
        {/each}
        {#if formatted.changed.hidden}<p class="muted">and {formatted.changed.hidden} more</p>{/if}
      </section>
    {/if}
    {#if formatted.reordered}
      <section class="diff-section" data-kind="reordered">
        <h4>Order changed</h4>
        <p>The relative order of tasks that exist in both versions changed.</p>
      </section>
    {/if}
  </div>

  {#if allowNewProject}
    <p class="choice-copy"><strong>Overwrite this project</strong> replaces the open project in one undoable step. <strong>Import as new project</strong> leaves this project unchanged and opens a separate imported copy. <strong>Cancel</strong> makes no change.</p>
  {/if}
  <div class="actions">
    <button type="button" disabled={applying} onclick={onReject}>{allowNewProject ? 'Cancel' : 'Reject'}</button>
    {#if allowNewProject}<button type="button" disabled={applying} onclick={onImport}>{applying ? 'Importing…' : 'Import as new project'}</button>{/if}
    <button type="button" class="primary" disabled={applying} onclick={onApply}>{applying ? 'Applying…' : allowNewProject ? 'Overwrite this project' : 'Apply changes'}</button>
  </div>
</section>

<style>
  .review { border: 1px solid var(--line); border-radius: 8px; padding: 12px; background: var(--panel); display: flex; flex-direction: column; min-height: 0; }
  h3, h4, h5, p { margin-top: 0; }
  .review h3 { font-size: 1rem; margin-bottom: 6px; }
  .diff-section { margin-top: 14px; }
  .diff-section h4 { margin-bottom: 7px; font-size: 0.95rem; }
  .plugin-summary { border-left: 3px solid var(--accent); padding-left: 10px; margin-bottom: 8px; }
  .plugin-summary p { white-space: pre-wrap; margin-bottom: 0; }
  .counts, .muted, .choice-copy { color: var(--muted); }
  .review-content { overflow: auto; min-height: 0; max-height: 58vh; padding-right: 4px; }
  :global(.plugin-window.resized) .review { flex: 1 1 auto; overflow: hidden; }
  :global(.plugin-window.resized) .review-content { flex: 1 1 auto; max-height: none; }
  .task-entry { border: 1px solid var(--line); border-radius: 7px; padding: 9px; margin-bottom: 8px; background: var(--bg-elevated); }
  .task-entry h5 { margin-bottom: 7px; }
  .removed-entry { color: var(--critical); background: color-mix(in srgb, var(--critical) 8%, transparent); }
  dl { margin: 0; }
  dl > div { display: grid; grid-template-columns: minmax(120px, 0.45fr) 1fr; gap: 8px; padding: 4px 0; border-top: 1px solid var(--line-soft); }
  dt { color: var(--muted); }
  dd { margin: 0; min-width: 0; }
  .change-line { display: grid; grid-template-columns: minmax(110px, 0.55fr) minmax(90px, 1fr) 16px minmax(90px, 1fr); gap: 8px; padding: 5px 0; border-top: 1px solid var(--line-soft); align-items: start; }
  .field { color: var(--muted); }
  .value, dd, .long-value div { overflow-wrap: anywhere; white-space: pre-wrap; }
  .arrow { color: var(--muted); }
  .long-value summary { cursor: pointer; color: var(--accent); }
  .long-value div { margin-top: 4px; padding: 7px; border: 1px solid var(--line-soft); border-radius: 5px; background: var(--bg-control); max-height: 180px; overflow: auto; }
  .actions { flex: none; display: flex; justify-content: flex-end; gap: 8px; margin-top: 10px; padding-top: 10px; border-top: 1px solid var(--line); }
</style>
