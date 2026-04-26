import { app, utilityProcess } from 'electron'
import type { UtilityProcess } from 'electron'
import { createWriteStream, existsSync, mkdirSync, renameSync, statSync, unlinkSync } from 'fs'
import { join } from 'path'
import { Readable, Transform } from 'stream'
import { pipeline } from 'stream/promises'
import { ALIGNMENT_MODEL } from '../../shared/alignment-model'
import type { AlignmentModelStatus } from '../../shared/types'
import { wavBufferToFloat32, type CharTimestamp } from './forced-alignment'
import { fileTranscribeLog } from './transcribe-log'

const ALIGN_CALL_TIMEOUT_MS = 30_000

interface AlignRequest {
  id: number
  type: 'align'
  samples: Float32Array
  text: string
}

type AlignResponse =
  | { id: number; ok: true; result: CharTimestamp[] }
  | { id: number; ok: false; error: string }

interface PendingCall {
  resolve: (value: CharTimestamp[]) => void
  reject: (reason: Error) => void
  timer: NodeJS.Timeout
}

/**
 * Manages the lifecycle of the wav2vec2 alignment ONNX model:
 * download / cancel / delete + lazy worker process for inference.
 *
 * Inference runs in a utility process so that an ORT crash (OOM, SIGTRAP)
 * cannot kill the main app. The worker is forked on the first align call
 * and respawned automatically on the next call after any unexpected exit.
 */
export class ForcedAlignerManager {
  private downloadAbort: AbortController | null = null
  private currentStatus: AlignmentModelStatus = { state: 'not-downloaded' }

  private worker: UtilityProcess | null = null
  private pendingCalls: Map<number, PendingCall> = new Map()
  private nextId = 1

  getModelDir(): string {
    const dir = join(app.getPath('userData'), 'models', 'alignment')
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    return dir
  }

  private modelPath(): string {
    return join(this.getModelDir(), ALIGNMENT_MODEL.modelFileName)
  }

  private vocabPath(): string {
    return join(this.getModelDir(), ALIGNMENT_MODEL.vocabFileName)
  }

  isDownloaded(): boolean {
    if (!existsSync(this.modelPath()) || !existsSync(this.vocabPath())) return false
    try {
      return statSync(this.modelPath()).size > 1_000_000
    } catch {
      return false
    }
  }

  getStatus(): AlignmentModelStatus {
    if (this.currentStatus.state === 'downloading') return this.currentStatus
    return this.isDownloaded() ? { state: 'ready' } : { state: 'not-downloaded' }
  }

  cancelDownload(): void {
    this.downloadAbort?.abort()
  }

  async download(onProgress?: (s: AlignmentModelStatus) => void): Promise<AlignmentModelStatus> {
    if (this.isDownloaded()) {
      this.currentStatus = { state: 'ready' }
      return this.currentStatus
    }
    this.downloadAbort = new AbortController()
    const signal = this.downloadAbort.signal
    try {
      await this.downloadFile(ALIGNMENT_MODEL.vocabUrl, this.vocabPath(), signal)
      await this.downloadFile(ALIGNMENT_MODEL.modelUrl, this.modelPath(), signal, onProgress)
      this.currentStatus = { state: 'ready' }
    } catch (error) {
      this.currentStatus = {
        state: 'error',
        error: error instanceof Error ? error.message : String(error),
      }
    } finally {
      this.downloadAbort = null
    }
    onProgress?.(this.currentStatus)
    return this.currentStatus
  }

  private async downloadFile(
    url: string,
    destination: string,
    signal: AbortSignal,
    onProgress?: (s: AlignmentModelStatus) => void
  ): Promise<void> {
    const tempPath = `${destination}.part-${Date.now()}`
    const response = await fetch(url, { redirect: 'follow', signal })
    if (!response.ok || !response.body) {
      throw new Error(`下載失敗 (HTTP ${response.status})`)
    }
    const total = Number(response.headers.get('content-length') ?? '0')
    let received = 0
    const tap = new Transform({
      transform: (chunk: Buffer, _enc, cb) => {
        received += chunk.length
        if (onProgress && total > 0) {
          this.currentStatus = {
            state: 'downloading',
            progress: Math.min(99, Math.round((received / total) * 100)),
            bytesDownloaded: received,
            totalBytes: total,
          }
          onProgress(this.currentStatus)
        }
        cb(null, chunk)
      },
    })
    try {
      await pipeline(
        Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]),
        tap,
        createWriteStream(tempPath)
      )
      if (existsSync(destination)) unlinkSync(destination)
      renameSync(tempPath, destination)
    } catch (error) {
      try {
        if (existsSync(tempPath)) unlinkSync(tempPath)
      } catch { /* ignore */ }
      throw error
    }
  }

  delete(): void {
    this.killWorker('model deleted')
    for (const p of [this.modelPath(), this.vocabPath()]) {
      try { unlinkSync(p) } catch { /* ignore */ }
    }
    this.currentStatus = { state: 'not-downloaded' }
  }

  async forcedAlign(wavBuffer: Buffer, text: string): Promise<CharTimestamp[]> {
    if (text.length === 0) return []
    const samples = wavBufferToFloat32(wavBuffer)
    return this.forcedAlignSamples(samples, text)
  }

  async forcedAlignSamples(samples: Float32Array, text: string): Promise<CharTimestamp[]> {
    if (text.length === 0) return []
    if (!this.isDownloaded()) {
      throw new Error('alignment model not downloaded')
    }
    await this.ensureWorker()
    const id = this.nextId++
    const worker = this.worker
    if (!worker) {
      throw new Error('alignment worker unavailable')
    }
    return new Promise<CharTimestamp[]>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pendingCalls.delete(id)) {
          reject(new Error(`alignment timed out after ${ALIGN_CALL_TIMEOUT_MS}ms`))
        }
      }, ALIGN_CALL_TIMEOUT_MS)
      this.pendingCalls.set(id, { resolve, reject, timer })
      const req: AlignRequest = { id, type: 'align', samples, text }
      worker.postMessage(req)
    })
  }

  private async ensureWorker(): Promise<void> {
    if (this.worker) return
    const workerPath = join(__dirname, 'alignment-worker.cjs')
    fileTranscribeLog('aligner.worker.fork', {
      workerPath,
      modelPath: this.modelPath(),
      vocabPath: this.vocabPath(),
    })
    const child = utilityProcess.fork(
      workerPath,
      [this.modelPath(), this.vocabPath()],
      { stdio: 'inherit' },
    )
    this.worker = child

    child.on('message', (raw: unknown) => {
      const msg = raw as AlignResponse
      if (!msg || typeof (msg as { id?: number }).id !== 'number') return
      const pending = this.pendingCalls.get(msg.id)
      if (!pending) return
      this.pendingCalls.delete(msg.id)
      clearTimeout(pending.timer)
      if (msg.ok) {
        pending.resolve(msg.result)
      } else {
        pending.reject(new Error(msg.error))
      }
    })

    child.on('exit', (code) => {
      fileTranscribeLog('aligner.worker.exit', {
        code,
        pendingCount: this.pendingCalls.size,
      })
      const err = new Error(`alignment worker exited (code=${code})`)
      for (const pending of this.pendingCalls.values()) {
        clearTimeout(pending.timer)
        pending.reject(err)
      }
      this.pendingCalls.clear()
      this.worker = null
    })
  }

  private killWorker(reason: string): void {
    if (!this.worker) return
    fileTranscribeLog('aligner.worker.kill', { reason })
    try {
      this.worker.kill()
    } catch { /* ignore */ }
    // exit handler will clear pendingCalls + null out worker
  }
}
