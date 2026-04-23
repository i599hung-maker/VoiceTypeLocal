import { app, BrowserWindow } from 'electron'
import { createWriteStream, existsSync, mkdirSync, statSync, unlinkSync } from 'fs'
import { join } from 'path'
import { pipeline } from 'stream/promises'
import { Readable } from 'stream'
import { IPC, LOCAL_LLM_MODEL_ID } from '../../shared/types'
import type { LocalLLMStatus, LocalLLMStatusState } from '../../shared/types'

const MODEL_FILE_NAME = `${LOCAL_LLM_MODEL_ID}.gguf`
const MODEL_DOWNLOAD_URL =
  'https://huggingface.co/ggml-org/gemma-4-E4B-it-GGUF/resolve/main/gemma-4-E4B-it-Q8_0.gguf'
// ~8.03 GB expected. Threshold set below actual size to catch complete files.
const EXPECTED_MIN_BYTES = 7 * 1024 * 1024 * 1024

let currentState: LocalLLMStatusState = 'not-downloaded'
let currentProgress = 0
let currentBytesDownloaded = 0
let currentBytesTotal = 0
let currentError: string | undefined
let activeDownloadController: AbortController | null = null

export function getModelDir(): string {
  const dir = join(app.getPath('userData'), 'models', 'local-llm')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return dir
}

export function getModelPath(): string {
  return join(getModelDir(), MODEL_FILE_NAME)
}

export function isModelDownloaded(): boolean {
  const path = getModelPath()
  if (!existsSync(path)) return false
  try {
    const st = statSync(path)
    return st.size >= EXPECTED_MIN_BYTES
  } catch {
    return false
  }
}

function buildStatus(): LocalLLMStatus {
  return {
    state: currentState,
    progress: currentProgress,
    bytesDownloaded: currentBytesDownloaded,
    bytesTotal: currentBytesTotal,
    modelPath: getModelPath(),
    error: currentError
  }
}

function emitProgress(): void {
  const status = buildStatus()
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send(IPC.LOCAL_LLM_PROGRESS, status)
    }
  }
}

export function getLocalLLMStatus(): LocalLLMStatus {
  // Refresh state from disk in case user deleted file externally
  if (currentState === 'not-downloaded' || currentState === 'ready') {
    currentState = isModelDownloaded() ? 'ready' : 'not-downloaded'
  }
  return buildStatus()
}

export function setLLMState(state: LocalLLMStatusState, error?: string): void {
  currentState = state
  currentError = error
  emitProgress()
}

export async function downloadLocalLLMModel(): Promise<LocalLLMStatus> {
  if (currentState === 'downloading') {
    return buildStatus()
  }

  if (isModelDownloaded()) {
    currentState = 'ready'
    return buildStatus()
  }

  activeDownloadController = new AbortController()
  currentState = 'downloading'
  currentProgress = 0
  currentBytesDownloaded = 0
  currentBytesTotal = 0
  currentError = undefined
  emitProgress()

  const target = getModelPath()
  const tmp = `${target}.part`

  try {
    if (existsSync(tmp)) unlinkSync(tmp)

    const response = await fetch(MODEL_DOWNLOAD_URL, {
      signal: activeDownloadController.signal,
      redirect: 'follow'
    })

    if (!response.ok || !response.body) {
      throw new Error(`HTTP ${response.status}`)
    }

    const contentLength = Number(response.headers.get('content-length') ?? 0)
    currentBytesTotal = Number.isFinite(contentLength) && contentLength > 0 ? contentLength : 0

    const writeStream = createWriteStream(tmp)
    const reader = response.body as unknown as ReadableStream<Uint8Array>

    let lastEmit = 0
    const progressStream = new Readable({
      read() { /* no-op */ }
    })

    void (async () => {
      try {
        const r = reader.getReader()
        while (true) {
          const { value, done } = await r.read()
          if (done) {
            progressStream.push(null)
            break
          }
          if (value) {
            currentBytesDownloaded += value.byteLength
            if (currentBytesTotal > 0) {
              currentProgress = (currentBytesDownloaded / currentBytesTotal) * 100
            }
            progressStream.push(Buffer.from(value))
            const now = Date.now()
            if (now - lastEmit > 400) {
              lastEmit = now
              emitProgress()
            }
          }
        }
      } catch (err) {
        progressStream.destroy(err as Error)
      }
    })()

    await pipeline(progressStream, writeStream)

    // Rename tmp → target
    const { renameSync } = await import('fs')
    renameSync(tmp, target)

    currentState = 'ready'
    currentProgress = 100
    currentError = undefined
    emitProgress()
    return buildStatus()
  } catch (error) {
    try { if (existsSync(tmp)) unlinkSync(tmp) } catch { /* ignore */ }
    const msg = error instanceof Error ? error.message : String(error)
    if (activeDownloadController?.signal.aborted) {
      currentState = 'not-downloaded'
      currentError = undefined
    } else {
      currentState = 'error'
      currentError = msg
    }
    emitProgress()
    return buildStatus()
  } finally {
    activeDownloadController = null
  }
}

export function cancelLocalLLMDownload(): void {
  activeDownloadController?.abort()
}

export function deleteLocalLLMModel(): LocalLLMStatus {
  const path = getModelPath()
  try {
    if (existsSync(path)) unlinkSync(path)
  } catch { /* ignore */ }
  currentState = 'not-downloaded'
  currentProgress = 0
  currentBytesDownloaded = 0
  currentBytesTotal = 0
  currentError = undefined
  emitProgress()
  return buildStatus()
}
