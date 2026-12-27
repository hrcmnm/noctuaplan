<script lang="ts">
  import { toDay, today } from '../lib/calendar'
  import { headerTiers, zoomLevel, type Range } from '../lib/timeline'

  let { range, pxPerDay, scrollLeft, viewport }: { range: Range; pxPerDay: number; scrollLeft: number; viewport: number } = $props()

  const ppd = $derived(pxPerDay)
  const from = $derived(range.origin + Math.floor(scrollLeft / ppd))
  const to = $derived(Math.min(range.origin + range.days, from + Math.ceil(viewport / ppd) + 1))
  const tiers = $derived(headerTiers(pxPerDay, from, to))
  const granularity = $derived(zoomLevel(pxPerDay))
  const todayDay = toDay(today())
</script>

<div class="header" style:width="{range.days * ppd}px">
  {#each tiers as tier, level (level)}
    <div class="tier">
      {#each tier as segment (segment.from)}
        <div class="segment" class:center={level === 1} class:today={level === 1 && granularity === 'day' && segment.from === todayDay}
          style:left="{(segment.from - range.origin) * ppd}px" style:width="{(segment.to - segment.from) * ppd}px">
          <!-- Keep the label of a long segment in view while scrolling. -->
          <span style:margin-left="{level === 0 ? Math.max(0, Math.min(scrollLeft - (segment.from - range.origin) * ppd, (segment.to - segment.from) * ppd - 70)) : 0}px">{segment.label}</span>
        </div>
      {/each}
    </div>
  {/each}
</div>

<style>
  .header { position: relative; height: 100%; color: var(--muted); }
  .tier { position: relative; height: 50%; }
  .segment { position: absolute; top: 0; bottom: 0; overflow: hidden; white-space: nowrap; border-right: 1px solid var(--line); border-bottom: 1px solid var(--line-soft); line-height: 22px; font-size: 11px; font-weight: 600; }
  .segment span { padding: 0 6px; }
  .center { text-align: center; font-weight: 500; }
  .center span { padding: 0; }
  .today { background: var(--accent); color: white; }
</style>
