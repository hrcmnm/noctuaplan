export interface SaveFileOptions {
  name: string
  mime: string
  description?: string
  extensions?: string[]
  content: () => string | Blob | Promise<string | Blob>
}

interface Writable {
  write(data: string | Blob): Promise<void>
  close(): Promise<void>
}

interface FileHandle {
  createWritable(): Promise<Writable>
}

interface PickerOptions {
  suggestedName?: string
  types?: { description?: string; accept: Record<string, string[]> }[]
}

type SaveFilePicker = (options?: PickerOptions) => Promise<FileHandle>

const isAbort = (error: unknown) => error instanceof DOMException && error.name === 'AbortError'

function download(name: string, mime: string, content: string | Blob): void {
  const link = document.createElement('a')
  const blob = typeof content === 'string' ? new Blob([content], { type: mime }) : content
  link.href = URL.createObjectURL(blob)
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}

export async function saveFile(file: SaveFileOptions): Promise<void> {
  const target = window as Window & { showSaveFilePicker?: SaveFilePicker }
  const picker = target.showSaveFilePicker
  if (picker) {
    let handle: FileHandle | null = null
    try {
      handle = await picker.call(window, {
        suggestedName: file.name,
        types: file.extensions ? [{ description: file.description, accept: { [file.mime]: file.extensions } }] : undefined,
      })
    } catch (error) {
      if (isAbort(error)) return
      if (error instanceof TypeError) {
        try {
          handle = await picker.call(window, { suggestedName: file.name })
        } catch (retryError) {
          if (isAbort(retryError)) return
        }
      }
    }
    if (handle) {
      const writable = await handle.createWritable()
      await writable.write(await file.content())
      await writable.close()
      return
    }
  }
  download(file.name, file.mime, await file.content())
}
