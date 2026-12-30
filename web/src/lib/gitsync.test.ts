// @vitest-environment jsdom
import source from '../../../builtin/git-sync/app.js?raw'
import { describe, expect, it, vi } from 'vitest'

function installGitSyncDOM() {
  document.body.innerHTML = `
    <main>
      <p id="status"></p>
      <form id="settings">
        <input id="url"><button id="connect" type="button">Connect</button>
        <div id="ref-inputs"><input id="branch"><input id="tag"></div>
        <label id="ref-select-label" hidden><select id="ref-select"></select></label>
        <p id="tag-readonly" hidden></p>
        <section id="tree-panel" hidden><span id="tree-title"></span><span id="tree-note"></span><div id="file-tree"></div></section>
        <input id="path">
        <input id="author-name"><input id="author-email"><input id="message">
      </form>
      <section id="ssh-key-section"><span id="key-state"></span><button id="choose-key"></button><input id="key-file" type="file"><button id="remove-key"></button></section>
      <p id="url-warning"></p>
      <button id="pull"></button><button id="push"></button><button id="forget"></button>
      <progress id="progress"></progress><div id="outcome"></div><div id="error"></div>
    </main>
    <div id="modal" hidden></div>`
}

function input(id: string, value: string) {
  const element = document.getElementById(id) as HTMLInputElement
  element.value = value
  element.dispatchEvent(new Event('input', { bubbles: true }))
}

async function boot(backend: ReturnType<typeof vi.fn>, status: Record<string, unknown> = {}) {
  ;(window as any).noctuaplan = {
    connect: vi.fn(async () => ({
      backend,
      alert: vi.fn(async () => undefined),
      propose: vi.fn(),
    })),
  }
  backend.mockImplementation(async (action: string) => {
    if (action === 'status') return { data: status }
    return {}
  })
  window.eval(source)
  await vi.waitFor(() => expect((document.getElementById('status') as HTMLElement).textContent).not.toBe(''))
}

describe('git sync plugin credential scoping', () => {
  it('does not resend cached HTTP credentials after the repository URL changes', async () => {
    installGitSyncDOM()
    let failNextPush = true
    const pushes: Record<string, unknown>[] = []
    const backend = vi.fn()
    await boot(backend)
    backend.mockImplementation(async (action: string, params: Record<string, unknown>) => {
      if (action === 'status') return { data: {} }
      if (action === 'save') return { data: {} }
      if (action === 'push') {
        pushes.push({ ...params })
        if (failNextPush) {
          failNextPush = false
          throw Object.assign(new Error('authentication required'), { code: 'auth_required' })
        }
        return { data: {}, message: 'Pushed' }
      }
      return {}
    })
    // Re-run start's already-completed status call is harmless; the mock above
    // handles every subsequent action.
    input('url', 'https://git-one.example/repo.git')
    input('path', 'plans/project.yaml')
    input('author-name', 'Ada')
    input('author-email', 'ada@example.com')
    input('message', 'Update')
    ;(document.getElementById('push') as HTMLButtonElement).click()
    await vi.waitFor(() => expect(document.getElementById('auth-user')).not.toBeNull())
    input('auth-user', 'gituser')
    ;(document.getElementById('auth-pass') as HTMLInputElement).value = 'secret-token'
    const modalButtons = Array.from(document.querySelectorAll('#modal button')) as HTMLButtonElement[]
    modalButtons.find((button) => button.textContent === 'Retry')!.click()
    await vi.waitFor(() => expect(pushes.length).toBe(2))
    expect(pushes[1].username).toBe('gituser')
    expect(pushes[1].password).toBe('secret-token')

    failNextPush = true
    input('url', 'https://git-two.example/repo.git')
    ;(document.getElementById('push') as HTMLButtonElement).click()
    await vi.waitFor(() => expect(pushes.length).toBe(3))
    expect(pushes[2].username).toBeUndefined()
    expect(pushes[2].password).toBeUndefined()
    await vi.waitFor(() => expect(document.getElementById('auth-user')).not.toBeNull())

    const credentialButtons = Array.from(document.querySelectorAll('#modal button')) as HTMLButtonElement[]
    credentialButtons.find((button) => button.textContent === 'Cancel')!.click()
    await vi.waitFor(() => expect((document.getElementById('push') as HTMLButtonElement).disabled).toBe(false))

    const beforeForgetCalls = backend.mock.calls.filter(([action]) => action === 'forget').length
    ;(document.getElementById('forget') as HTMLButtonElement).click()
    await vi.waitFor(() => expect(document.getElementById('modal')!.textContent).toContain('deletes the stored repository settings'))
    expect(backend.mock.calls.filter(([action]) => action === 'forget')).toHaveLength(beforeForgetCalls)
    const confirmButtons = Array.from(document.querySelectorAll('#modal button')) as HTMLButtonElement[]
    confirmButtons.find((button) => button.textContent === 'Forget settings')!.click()
    await vi.waitFor(() => expect(backend.mock.calls.filter(([action]) => action === 'forget')).toHaveLength(beforeForgetCalls + 1))
  })
})

describe('git sync repository browser', () => {
  it('selects files, creates paths, disables push for tags and discards stale file responses', async () => {
    installGitSyncDOM()
    let filesCalls = 0
    let resolveSecondFiles: ((value: unknown) => void) | null = null
    const backend = vi.fn()
    await boot(backend)
    backend.mockImplementation(async (action: string, params: Record<string, unknown>) => {
      if (action === 'status') return { data: {} }
      if (action === 'connect') return { data: { branches: ['main', 'feature'], tags: ['v1'], default_branch: 'main', empty: false } }
      if (action === 'files') {
        filesCalls++
        if (filesCalls === 1) {
          return { data: { files: [
            { path: 'nested/project.yaml', selectable: true },
            { path: 'nested/linked.yaml', selectable: false },
            { path: 'README.md', selectable: true },
          ], truncated: false } }
        }
        return await new Promise((resolve) => { resolveSecondFiles = resolve })
      }
      return {}
    })

    input('url', 'https://public.example/repo.git')
    ;(document.getElementById('connect') as HTMLButtonElement).click()
    await vi.waitFor(() => expect(Array.from(document.querySelectorAll('.tree-file')).some((element) => element.textContent === 'project.yaml')).toBe(true))
    const select = document.getElementById('ref-select') as HTMLSelectElement
    expect(Array.from(select.querySelectorAll('optgroup')).map((group) => group.label)).toEqual(['Branches', 'Tags'])
    expect(select.value).toBe('branch:main')

    const file = Array.from(document.querySelectorAll('.tree-file')) as HTMLButtonElement[]
    const project = file.find((element) => element.textContent === 'project.yaml')!
    project.click()
    expect((document.getElementById('path') as HTMLInputElement).value).toBe('nested/project.yaml')
    const selectedProject = Array.from(document.querySelectorAll('.tree-file')).find((element) => element.textContent === 'project.yaml')!
    expect(selectedProject.getAttribute('aria-selected')).toBe('true')
    const symlink = file.find((element) => element.textContent === 'linked.yaml')!
    expect(symlink.disabled).toBe(true)

    const newButtons = Array.from(document.querySelectorAll('.new-file')) as HTMLButtonElement[]
    newButtons[0].click()
    const path = document.getElementById('path') as HTMLInputElement
    expect(path.value).toBe('project.yaml')
    expect(document.activeElement).toBe(path)
    expect(path.selectionStart).toBe(0)
    expect(path.selectionEnd).toBe('project'.length)

    select.value = 'tag:v1'
    select.dispatchEvent(new Event('change', { bubbles: true }))
    await vi.waitFor(() => expect(filesCalls).toBe(2))
    expect((document.getElementById('push') as HTMLButtonElement).disabled).toBe(true)
    expect((document.getElementById('tag-readonly') as HTMLElement).hidden).toBe(false)

    input('url', 'https://other.example/repo.git')
    resolveSecondFiles!({ data: { files: [{ path: 'stale.yaml', selectable: true }], truncated: false } })
    await vi.waitFor(() => expect((document.getElementById('push') as HTMLButtonElement).disabled).toBe(false))
    expect((document.getElementById('tree-panel') as HTMLElement).hidden).toBe(true)
    expect(document.body.textContent).not.toContain('stale.yaml')
  })


  it('offers branch main and a root new-file control for an empty repository', async () => {
    installGitSyncDOM()
    const backend = vi.fn()
    await boot(backend)
    backend.mockImplementation(async (action: string) => {
      if (action === 'status') return { data: {} }
      if (action === 'connect') return { data: { branches: [], tags: [], default_branch: '', empty: true } }
      if (action === 'files') return { data: { files: [], truncated: false } }
      return {}
    })
    input('url', 'https://public.example/empty.git')
    ;(document.getElementById('connect') as HTMLButtonElement).click()
    await vi.waitFor(() => expect(document.body.textContent).toContain('This repository is empty'))
    expect((document.getElementById('ref-select') as HTMLSelectElement).value).toBe('branch:main')
    const rootNew = Array.from(document.querySelectorAll('.new-file')).find((element) => element.textContent === 'New file here') as HTMLButtonElement
    expect(rootNew).toBeTruthy()
    rootNew.click()
    expect((document.getElementById('path') as HTMLInputElement).value).toBe('project.yaml')
  })
})
