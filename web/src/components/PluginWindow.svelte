<script lang="ts" module>
  import type { Rect } from '../lib/plugins/resize'

  let rememberedWindowRect: Rect | null = null
</script>

<script lang="ts">
  import { onMount, untrack } from 'svelte'
  import { api, ApiError } from '../lib/api'
  import { app } from '../lib/app.svelte'
  import { diffDocs, type DocDiff } from '../lib/plugins/diff'
  import { formatDiff } from '../lib/plugins/format'
  import { streamNDJSON, type BackendEvent } from '../lib/plugins/ndjson'
  import type { Artifact, PluginInfo } from '../lib/plugins/protocol'
  import { clampRectToViewport, resizeCursor, resizeDirections, resizeRect, type ResizeDirection } from '../lib/plugins/resize'
  import { PluginSession } from '../lib/plugins/session'
  import { saveFile } from '../lib/save'
  import type { Doc } from '../lib/types'
  import Icon from './Icon.svelte'
  import PluginReview from './PluginReview.svelte'

  let { plugin: pluginProp }: { plugin: PluginInfo } = $props()
  const plugin = untrack(() => pluginProp)

  interface Review {
    yaml: string
    summary?: string
    allowNewProject: boolean
    document: Doc
    base: Doc
    diff: DocDiff
    resolve: (value: unknown) => void
    reject: (error: Error) => void
  }

  type VaultMode = 'create' | 'unlock' | 'reset' | null

  let element = $state<HTMLDialogElement>()
  let frame = $state<HTMLIFrameElement>()
  let prepared = $state(false)
  let launchError = $state('')
  let fatal = $state('')
  let artifacts = $state<Artifact[]>([])
  let review = $state.raw<Review | null>(null)
  let applying = $state(false)
  let session: PluginSession | undefined
  let base = $state.raw<Doc | null>(null)
  let baseSlug = ''
  let snapshotYaml = ''
  let starting = false
  let generation = 0
  let loadFrame: HTMLIFrameElement | undefined
  let loadListener: (() => void) | undefined
  let loads = 0
  let vaultMode = $state<VaultMode>(null)
  let vaultError = $state('')
  let vaultPassword = $state('')
  let vaultRepeat = $state('')
  let vaultBusy = $state(false)
  let windowRect = $state.raw<Rect | null>(rememberedWindowRect)
  let resizing = $state.raw<{ direction: ResizeDirection; pointerId: number; start: Rect; pointerX: number; pointerY: number } | null>(null)

  const explicitWindowStyle = $derived(windowRect ? `left:${windowRect.x}px; top:${windowRect.y}px; width:${windowRect.width}px; height:${windowRect.height}px; margin:0;` : undefined)

  const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
  const usesVault = plugin.capabilities.includes('vault')
  const capabilities = () => [
    ...(plugin.capabilities.includes('project:read') ? ['Reads the project'] : []),
    ...(plugin.capabilities.includes('project:write') ? ['Can propose project changes'] : []),
    ...(plugin.capabilities.includes('files') ? ['Can offer files'] : []),
    ...(plugin.capabilities.includes('vault') ? ['Uses encrypted settings'] : []),
    ...(plugin.backend ? ['Runs a backend helper'] : []),
  ]

  onMount(() => {
    element?.showModal()
    const header = element?.querySelector('header')
    header?.addEventListener('dblclick', resetWindowSize)
    const reclamp = () => {
      if (!windowRect) return
      windowRect = clampRectToViewport(windowRect, { width: window.innerWidth, height: window.innerHeight })
      rememberedWindowRect = windowRect
    }
    window.addEventListener('resize', reclamp)
    reclamp()
    void start()
    return () => {
      window.removeEventListener('resize', reclamp)
      header?.removeEventListener('dblclick', resetWindowSize)
      document.body.classList.remove('plugin-resizing')
      cleanup()
      if (app.activePlugin?.id === plugin.id) app.activePlugin = null
    }
  })

  function invalidate() {
    generation++
  }

  function clearLoadListener() {
    if (loadFrame && loadListener) loadFrame.removeEventListener('load', loadListener)
    loadFrame = undefined
    loadListener = undefined
  }

  function cleanup() {
    invalidate()
    clearLoadListener()
    session?.dispose()
    session = undefined
    if (review) {
      review.reject(new Error('The plugin window was closed.'))
      review = null
    }
    frame?.removeAttribute('src')
    frame = undefined
    loads = 0
    starting = false
    vaultPassword = ''
    vaultRepeat = ''
  }

  function viewportSize() {
    return { width: window.innerWidth, height: window.innerHeight }
  }

  function beginResize(direction: ResizeDirection, event: PointerEvent) {
    if (!element || resizing) return
    event.preventDefault()
    event.stopPropagation()
    const box = element.getBoundingClientRect()
    const start = { x: box.left, y: box.top, width: box.width, height: box.height }
    resizing = { direction, pointerId: event.pointerId, start, pointerX: event.clientX, pointerY: event.clientY }
    document.body.classList.add('plugin-resizing')
    try {
      ;(event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId)
    } catch {
    }
  }

  function moveResize(event: PointerEvent) {
    if (!resizing || resizing.pointerId !== event.pointerId) return
    event.preventDefault()
    event.stopPropagation()
    windowRect = resizeRect(resizing.start, resizing.direction, event.clientX - resizing.pointerX, event.clientY - resizing.pointerY, viewportSize())
    rememberedWindowRect = windowRect
  }

  function endResize(event: PointerEvent) {
    if (!resizing || resizing.pointerId !== event.pointerId) return
    event.preventDefault()
    event.stopPropagation()
    resizing = null
    document.body.classList.remove('plugin-resizing')
  }

  function resetWindowSize(event: MouseEvent) {
    if ((event.target as HTMLElement).closest('button')) return
    rememberedWindowRect = null
    windowRect = null
  }

  function closeWindow(note?: string) {
    if (note) app.toast(note)
    cleanup()
    element?.close()
    if (app.activePlugin?.id === plugin.id) app.activePlugin = null
  }

  function dialogClosed() {
    cleanup()
    if (app.activePlugin?.id === plugin.id) app.activePlugin = null
  }

  async function start() {
    const ticket = ++generation
    launchError = ''
    vaultError = ''
    if (usesVault) {
      try {
        const status = await api.vaultStatus()
        if (ticket !== generation) return
        if (!status.unlocked) {
          vaultError = status.error ?? ''
          vaultMode = status.initialized ? 'unlock' : 'create'
          return
        }
      } catch (e) {
        if (ticket === generation) launchError = message(e)
        return
      }
    }
    await prepare()
  }

  async function unlockVault(create: boolean) {
    if (vaultBusy) return
    vaultError = ''
    if (vaultPassword.length < 8) {
      vaultError = 'The password must be at least 8 characters.'
      return
    }
    if (create && vaultPassword !== vaultRepeat) {
      vaultError = 'The passwords do not match.'
      return
    }
    vaultBusy = true
    const ticket = generation
    try {
      await api.vaultUnlock(vaultPassword)
      vaultPassword = ''
      vaultRepeat = ''
      if (ticket !== generation) return
      vaultMode = null
      await prepare()
    } catch (e) {
      if (ticket === generation) vaultError = message(e)
    } finally {
      vaultBusy = false
    }
  }

  async function resetVault() {
    if (vaultBusy) return
    vaultBusy = true
    try {
      await api.vaultReset()
      vaultMode = 'create'
      vaultError = ''
    } catch (e) {
      vaultError = message(e)
    } finally {
      vaultBusy = false
    }
  }

  async function lockVault() {
    try {
      await api.vaultLock()
      closeWindow('Plugin vault locked.')
    } catch (e) {
      app.toast(message(e), true)
    }
  }

  async function prepare() {
    const ticket = ++generation
    launchError = ''
    try {
      const opened = await app.preparePluginRun(plugin)
      if (ticket !== generation) return
      base = opened.base
      baseSlug = opened.slug
      snapshotYaml = opened.yaml ?? ''
      prepared = true
    } catch (e) {
      if (ticket === generation) launchError = message(e)
    }
  }

  $effect(() => {
    const current = frame
    if (!prepared || !current || session || starting || fatal) return
    starting = true
    loads = 0
    const activeSession = new PluginSession({
      plugin,
      iframe: current,
      theme: document.documentElement.dataset.theme === 'light' ? 'light' : 'dark',
      ...(snapshotYaml && plugin.capabilities.includes('project:read') ? { project: { slug: baseSlug, yaml: snapshotYaml } } : {}),
      onEvent: (event) => {
        clearLoadListener()
        session = undefined
        if (event.type === 'close') closeWindow(event.message)
        else {
          fatal = event.message
          if (review) {
            review.reject(new Error(event.message))
            review = null
          }
          current.removeAttribute('src')
        }
      },
      onCall: backendCall,
      onPropose: propose,
      onFiles: async (files) => {
        artifacts = [...artifacts, ...files]
        return { accepted: files.length }
      },
      onAlert: async (title, text) => {
        await app.alert(title, text)
        return { dismissed: true }
      },
    })
    session = activeSession
    loadListener = () => {
      loads++
      if (loads > 1) activeSession.navigation()
    }
    loadFrame = current
    current.addEventListener('load', loadListener)
    current.src = `/plugins/${encodeURIComponent(plugin.id)}/${plugin.entry}`
  })

  async function backendCall(action: string, params: Record<string, unknown>, progress: (message: string, percent?: number) => void, signal: AbortSignal): Promise<unknown> {
    const project = plugin.capabilities.includes('project:read') ? { slug: baseSlug, yaml: snapshotYaml } : undefined
    const res = await fetch(`/api/plugins/${encodeURIComponent(plugin.id)}/actions/${encodeURIComponent(action)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-NoctuaPlan': '1' },
      body: JSON.stringify({ params, ...(project ? { project } : {}) }),
      signal,
    })
    if (!res.ok) {
      const failure = await res.json().catch(() => ({}))
      throw new Error(failure.error ?? `The backend request failed (${res.status}).`)
    }
    if (!res.body) throw new Error('The backend response could not be read.')
    let result: BackendEvent | undefined
    let failure: (Error & { code?: string; data?: unknown }) | undefined
    try {
      await streamNDJSON(res.body, (event) => {
        if (event.type === 'progress') progress(event.message ?? '', event.percent)
        else if (event.type === 'result') result = event
        else {
          failure = new Error(event.message || 'The backend failed.') as Error & { code?: string; data?: unknown }
          if (event.code) failure.code = event.code
          if (event.data !== undefined) failure.data = event.data
        }
      })
    } catch (e) {
      if (!failure) failure = e instanceof Error ? e : new Error(String(e))
    }
    if (failure) throw failure
    if (!result) throw new Error('The backend finished without a result.')
    return { ...(result.yaml !== undefined && { yaml: result.yaml }), ...(result.data !== undefined && { data: result.data }), ...(result.message !== undefined && { message: result.message }) }
  }

  function stale(): boolean {
    return !app.doc || app.doc !== base || app.slug !== baseSlug || !!app.conflict
  }

  async function refreshAfterStale(): Promise<Error> {
    await app.flush()
    if (app.doc && app.slug) {
      snapshotYaml = await app.exportYaml(app.slug)
      base = app.doc
      baseSlug = app.slug
    }
    const error = new Error('The project changed since the plugin read it. Run the action again.') as Error & { yaml?: string }
    if (snapshotYaml) error.yaml = snapshotYaml
    return error
  }

  async function propose(yaml: string, summary: string | undefined, allowNewProject: boolean, signal: AbortSignal): Promise<unknown> {
    if (review) throw new Error('Another project review is already open.')
    let document: Doc
    try {
      document = (await api.preview(yaml, signal)).document
    } catch (e) {
      throw new Error(`The proposed project is invalid: ${message(e)}`)
    }
    if (stale()) throw await refreshAfterStale()
    const diff = diffDocs(base!, document)
    if (diff.empty) return { outcome: 'unchanged' }
    return new Promise((resolve, reject) => {
      review = { yaml, ...(summary !== undefined && { summary }), allowNewProject, document, base: base!, diff, resolve, reject }
    })
  }

  function settleRejection() {
    const current = review
    if (!current) return
    review = null
    current.resolve({ outcome: 'rejected' })
  }

  async function applyReview() {
    const current = review
    if (!current || applying) return
    applying = true
    try {
      if (stale()) {
        review = null
        current.reject(await refreshAfterStale())
        return
      }
      const accepted = app.mutate((draft) => {
        draft.project = structuredClone(current.document.project)
        draft.tasks = structuredClone(current.document.tasks)
      })
      if (!accepted) {
        review = null
        current.reject(new Error('NoctuaPlan rejected the proposed project changes.'))
        return
      }
      await app.flush()
      if (app.dirty || app.conflict || app.saveFailed) {
        review = null
        current.reject(new Error(app.conflict ?? 'The proposed changes could not be saved.'))
        return
      }
      const yaml = await app.exportYaml(baseSlug)
      snapshotYaml = yaml
      base = app.doc
      review = null
      current.resolve({ outcome: 'applied', yaml })
    } catch (e) {
      review = null
      current.reject(e instanceof Error ? e : new Error(String(e)))
    } finally {
      applying = false
    }
  }

  async function importReview() {
    const current = review
    if (!current || applying) return
    applying = true
    try {
      if (stale()) {
        review = null
        current.reject(await refreshAfterStale())
        return
      }
      const oldSlug = baseSlug
      const created = await api.importArchive(current.yaml)
      if (usesVault) {
        try {
          await api.vaultCopy(plugin.id, oldSlug, created.slug)
        } catch (e) {
          if (!(e instanceof ApiError && e.status === 404)) throw e
        }
      }
      await app.refreshList()
      await app.open(created.slug)
      if (app.slug !== created.slug || !app.doc) throw new Error('The imported project could not be opened.')
      const yaml = await app.exportYaml(created.slug)
      snapshotYaml = yaml
      base = app.doc
      baseSlug = created.slug
      review = null
      current.resolve({ outcome: 'imported', yaml, slug: created.slug })
    } catch (e) {
      review = null
      current.reject(e instanceof Error ? e : new Error(String(e)))
    } finally {
      applying = false
    }
  }

  function extension(name: string): string[] | undefined {
    const ext = /(?:^|[^/\\])(\.[A-Za-z0-9]{1,12})$/.exec(name)?.[1]
    return ext ? [ext] : undefined
  }

  async function saveArtifact(artifact: Artifact) {
    try {
      await saveFile({
        name: artifact.name,
        mime: artifact.mime,
        extensions: extension(artifact.name),
        content: () => (typeof artifact.content === 'string' ? artifact.content : new Blob([artifact.content], { type: artifact.mime })),
      })
    } catch (e) {
      app.toast(message(e), true)
    }
  }

  const formattedReview = $derived(review ? formatDiff(review.diff, review.base, review.document) : null)
</script>

<dialog
  class="plugin-window"
  class:resized={!!windowRect}
  style={explicitWindowStyle}
  bind:this={element}
  oncancel={(e) => (e.preventDefault(), closeWindow())}
  onclose={dialogClosed}
>
  {#each resizeDirections as direction (direction)}
    <div
      class="resize-handle resize-{direction}"
      style:cursor={resizeCursor(direction)}
      data-resize={direction}
      aria-hidden="true"
      onpointerdown={(e) => beginResize(direction, e)}
      onpointermove={moveResize}
      onpointerup={endResize}
      onpointercancel={endResize}
      onlostpointercapture={endResize}
    ></div>
  {/each}
  <header>
    <div>
      <h2>{plugin.name}</h2>
      <p>{capabilities().join(' · ')}</p>
    </div>
    <div class="header-actions">
      {#if usesVault && prepared}<button type="button" onclick={() => void lockVault()}>Lock</button>{/if}
      <button class="icon" aria-label="Close plugin" onclick={() => closeWindow()}><Icon name="close" /></button>
    </div>
  </header>

  <div class="plugin-body">
  {#if vaultMode}
    <section class="vault" aria-label="Plugin vault">
      {#if vaultMode === 'create'}
        <h3>Create a vault password</h3>
        <p>Git Sync stores repository settings and SSH keys encrypted with this password. It cannot be recovered: if you forget it, the stored settings and keys are lost.</p>
        <label>Password <input type="password" autocomplete="new-password" bind:value={vaultPassword} /></label>
        <label>Repeat password <input type="password" autocomplete="new-password" bind:value={vaultRepeat} /></label>
        {#if vaultError}<div class="banner" role="alert">{vaultError}</div>{/if}
        <div class="vault-actions">
          <button type="button" onclick={() => closeWindow()}>Cancel</button>
          <button type="button" class="primary" disabled={vaultBusy} onclick={() => void unlockVault(true)}>{vaultBusy ? 'Creating…' : 'Create vault'}</button>
        </div>
      {:else if vaultMode === 'unlock'}
        <h3>Unlock plugin settings</h3>
        <p>Enter the vault password. It is held only in this server process until you lock the vault or the server stops.</p>
        <label>Password <input type="password" autocomplete="current-password" bind:value={vaultPassword} /></label>
        {#if vaultError}<div class="banner" role="alert">{vaultError}</div>{/if}
        <div class="vault-actions">
          <button type="button" onclick={() => closeWindow()}>Cancel</button>
          <button type="button" class="danger" onclick={() => (vaultMode = 'reset')}>Forgot password</button>
          <button type="button" class="primary" disabled={vaultBusy} onclick={() => void unlockVault(false)}>{vaultBusy ? 'Unlocking…' : 'Unlock'}</button>
        </div>
      {:else}
        <h3>Reset the plugin vault?</h3>
        <p>This permanently deletes all encrypted plugin settings and keys for every project. The projects themselves are not affected.</p>
        {#if vaultError}<div class="banner" role="alert">{vaultError}</div>{/if}
        <div class="vault-actions">
          <button type="button" onclick={() => (vaultMode = 'unlock')}>Back</button>
          <button type="button" onclick={() => closeWindow()}>Cancel</button>
          <button type="button" class="danger" disabled={vaultBusy} onclick={() => void resetVault()}>Delete vault</button>
        </div>
      {/if}
    </section>
  {:else if launchError}
    <div class="banner" role="alert"><Icon name="warning" /> {launchError}</div>
  {:else if !prepared}
    <p class="muted">Opening {plugin.name}…</p>
  {/if}
  {#if fatal}
    <div class="banner" role="alert"><Icon name="warning" /> {fatal}</div>
  {/if}

  {#if prepared && !fatal}
    <iframe bind:this={frame} class:concealed={!!review} class:dragging={!!resizing} title={plugin.name} sandbox="allow-scripts" referrerpolicy="no-referrer"></iframe>
  {/if}

  {#if artifacts.length}
    <section class="files" aria-label="Files offered by the plugin">
      <h3>Files from this run</h3>
      <ul>
        {#each artifacts as artifact, index (artifact.name + index)}
          <li><span>{artifact.name} <small>{artifact.mime}</small></span><button type="button" onclick={() => void saveArtifact(artifact)}><Icon name="download" /> Save</button></li>
        {/each}
      </ul>
    </section>
  {/if}

  {#if review && formattedReview}
    <PluginReview
      summary={review.summary}
      formatted={formattedReview}
      {applying}
      allowNewProject={review.allowNewProject}
      onReject={settleRejection}
      onApply={() => void applyReview()}
      onImport={() => void importReview()}
    />
  {/if}
  </div>
</dialog>

<style>
  .plugin-window { width: min(900px, 96vw); max-width: 96vw; overflow: hidden; display: flex; flex-direction: column; }
  .plugin-window.resized { position: fixed; right: auto; bottom: auto; max-width: none; max-height: none; box-sizing: border-box; }
  header { flex: none; display: flex; justify-content: space-between; align-items: start; gap: 16px; margin-bottom: 8px; user-select: none; }
  h2, h3, p { margin-top: 0; }
  header h2 { margin-bottom: 3px; }
  header p, .muted, small, .vault p { color: var(--muted); }
  .header-actions { display: flex; align-items: center; gap: 8px; }
  .plugin-body { flex: 1 1 auto; min-height: 0; overflow: auto; display: flex; flex-direction: column; }
  iframe { width: 100%; height: 65vh; flex: none; border: 1px solid var(--line); border-radius: 8px; background: var(--panel); }
  .plugin-window.resized iframe { flex: 1 1 auto; height: auto; min-height: 120px; }
  iframe.concealed { display: none; }
  iframe.dragging { pointer-events: none; }
  .resize-handle { position: absolute; z-index: 5; touch-action: none; }
  .resize-n { top: 0; left: 14px; right: 14px; height: 8px; }
  .resize-s { bottom: 0; left: 14px; right: 14px; height: 8px; }
  .resize-e { right: 0; top: 14px; bottom: 14px; width: 8px; }
  .resize-w { left: 0; top: 14px; bottom: 14px; width: 8px; }
  .resize-ne, .resize-nw, .resize-se, .resize-sw { width: 14px; height: 14px; z-index: 6; }
  .resize-ne { top: 0; right: 0; }
  .resize-nw { top: 0; left: 0; }
  .resize-se { bottom: 0; right: 0; }
  .resize-sw { bottom: 0; left: 0; }
  :global(body.plugin-resizing) { user-select: none; }
  .banner { display: flex; gap: 8px; align-items: center; padding: 10px; border: 1px solid var(--critical); border-radius: 8px; color: var(--critical); margin: 8px 0; }
  .vault { max-width: 560px; margin: 12px auto; width: 100%; display: flex; flex-direction: column; gap: 10px; }
  .vault label { display: flex; flex-direction: column; gap: 4px; color: var(--muted); }
  .vault-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 4px; }
  .files { margin-top: 10px; }
  .files h3 { font-size: 1rem; margin-bottom: 6px; }
  .files ul { list-style: none; padding: 0; margin: 0; max-height: 120px; overflow: auto; }
  .files li { display: flex; align-items: center; justify-content: space-between; gap: 12px; border-bottom: 1px solid var(--line); padding: 6px 0; }
</style>
