<script lang="ts" module>
  const paths = {
    plus: 'M12 5v14M5 12h14',
    minus: 'M5 12h14',
    indent: 'M3 6h18M11 12h10M3 18h18M3 9l4 3-4 3',
    outdent: 'M3 6h18M11 12h10M3 18h18M7 9l-4 3 4 3',
    trash: 'M4 7h16M10 11v6M14 11v6M5 7l1 13h12l1-13M9 7V4h6v3',
    undo: 'M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3',
    redo: 'm15 14 5-5-5-5M20 9H10a6 6 0 0 0 0 12h3',
    expand: 'm7 15 5 5 5-5M7 9l5-5 5 5',
    collapse: 'm7 20 5-5 5 5M7 4l5 5 5-5',
    right: 'm9 6 6 6-6 6',
    down: 'm6 9 6 6 6-6',
    columns: 'M4 4h16v16H4zM10 4v16M15 4v16',
    upload: 'M12 15V4M7 9l5-5 5 5M4 17v3h16v-3',
    download: 'M12 4v11M7 10l5 5 5-5M4 17v3h16v-3',
    settings: 'M4 7h10M18 7h2M4 17h2M10 17h10M16 5v4M8 15v4',
    copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
    pencil: 'm4 20 4-1L19 8l-3-3L5 16zM14 7l3 3',
    close: 'M6 6l12 12M18 6 6 18',
    sidebar: 'M4 4h16v16H4zM9 4v16',
    warning: 'M12 4 2 20h20zM12 10v4M12 17v.5',
    flag: 'M5 21V4h11l-2 4 2 4H5',
    note: 'M6 3h9l4 4v14H6zM9 12h7M9 16h7',
    help: 'M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 .9-1 1.7v.5M12 17v.5M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z',
    sun: 'M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
    moon: 'M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z',
    monitor: 'M2 5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2zM8 21h8M12 17v4',
    plug: 'M9 7V3m6 4V3M7 7h10v4a5 5 0 0 1-10 0V7zm5 9v5',
  }
  export type IconName = keyof typeof paths
</script>

<script lang="ts">
  let { name, size = 16 }: { name: IconName; size?: number } = $props()
</script>

<svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d={paths[name]} />
</svg>
