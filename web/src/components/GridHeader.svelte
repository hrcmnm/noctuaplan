<script lang="ts">
  import { app } from '../lib/app.svelte'

  let dragging = $state<string | null>(null)

  function resize(event: PointerEvent, key: string, width: number) {
    event.preventDefault()
    const handle = event.currentTarget as HTMLElement
    const from = event.clientX
    handle.setPointerCapture(event.pointerId)
    handle.onpointermove = (e) => (app.prefs.columns.widths[key] = Math.max(36, width + e.clientX - from))
    handle.onlostpointercapture = () => {
      handle.onpointermove = null
      app.savePrefs()
    }
  }

  function drop(target: string) {
    if (!dragging || dragging === target) return
    const order = app.columns.map((c) => c.key)
    const after = order.indexOf(dragging) < order.indexOf(target)
    order.splice(order.indexOf(dragging), 1)
    order.splice(order.indexOf(target) + (after ? 1 : 0), 0, dragging)
    app.prefs.columns.order = order
    app.savePrefs()
  }
</script>

<div class="row" role="row">
  {#each app.shownColumns as column (column.key)}
    <div class="th" role="columnheader" tabindex="-1" style:width="{column.width}px" class:dragging={dragging === column.key}
      ondragover={(e) => dragging && e.preventDefault()}
      ondrop={(e) => (e.preventDefault(), drop(column.key))}>
      <span class="title" role="button" tabindex="-1" draggable="true" title="{column.title} (drag to reorder)"
        ondragstart={(e) => ((dragging = column.key), e.dataTransfer!.setData('text/plain', column.key))}
        ondragend={() => (dragging = null)}>{column.title}</span>
      <span class="resize" role="separator" aria-orientation="vertical" onpointerdown={(e) => resize(e, column.key, column.width)}></span>
    </div>
  {/each}
</div>

<style>
  .row { display: flex; height: 100%; }
  .th { position: relative; flex: none; display: flex; align-items: flex-end; padding: 0 8px 6px; border-right: 1px solid var(--line); font-weight: 600; color: var(--muted); }
  .th.dragging { opacity: 0.4; }
  .title { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; cursor: grab; }
  .resize { position: absolute; top: 0; bottom: 0; right: -3px; width: 7px; cursor: col-resize; z-index: 1; }
  .resize:hover { background: var(--accent); opacity: 0.4; }
</style>
