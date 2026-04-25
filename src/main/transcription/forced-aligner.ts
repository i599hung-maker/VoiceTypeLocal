import { app } from 'electron'
import { createWriteStream, existsSync, mkdirSync, renameSync, statSync, unlinkSync } from 'fs'
import { join } from 'path'
import { Readable, Transform } from 'stream'
import { pipeline } from 'stream/promises'
import { ALIGNMENT_MODEL } from '../../shared/alignment-model'
import type { AlignmentModelStatus } from '../../shared/types'
import {
  forcedAlign,
  forcedAlignSamples,
  loadAlignmentSession,
  type AlignmentSession,
  type CharTimestamp,
} from './forced-alignment'
import { fileTranscribeLog, memSnapshotMB } from './transcribe-log'

/**
 * Manages the lifecycle of the wav2vec2 alignment ONNX model:
 * download / cancel / delete + lazy ONNX session creation.
 *
 * Mirrors the structure of WhisperManager. One singleton per main process.
 */
export class ForcedAlignerManager {
  private session: AlignmentSession | null = null
  private downloadAbort: AbortController | null = null
  private currentStatus: AlignmentModelStatus = { state: 'not-downloaded' }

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
      // Smaller than this means a corrupt or partial download — treat as missing.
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
      // Vocab first (small)
      await this.downloadFile(ALIGNMENT_MODEL.vocabUrl, this.vocabPath(), signal)
      // Then model (large; this drives the progress UI)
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
      } catch {
        // ignore temp cleanup errors
      }
      throw error
    }
  }

  delete(): void {
    this.session = null
    for (const p of [this.modelPath(), this.vocabPath()]) {
      try { unlinkSync(p) } catch { /* ignore */ }
    }
    this.currentStatus = { state: 'not-downloaded' }
  }

  async getOrCreateSession(): Promise<AlignmentSession> {
    if (this.session) return this.session
    if (!this.isDownloaded()) {
      fileTranscribeLog('aligner.session.create.skip', { reason: 'model not downloaded' })
      throw new Error('alignment model not downloaded')
    }
    fileTranscribeLog('aligner.session.create.start', {
      modelPath: this.modelPath(),
      vocabPath: this.vocabPath(),
      mem: memSnapshotMB(),
    })
    const start = Date.now()
    try {
      this.session = await loadAlignmentSession(this.modelPath(), this.vocabPath())
      fileTranscribeLog('aligner.session.create.done', {
        loadMs: Date.now() - start,
        inputNames: this.session.ortSession.inputNames,
        outputNames: this.session.ortSession.outputNames,
        vocabSize: this.session.vocab.size,
        blankTokenId: this.session.blankTokenId,
        unkTokenId: this.session.unkTokenId,
        mem: memSnapshotMB(),
      })
      return this.session
    } catch (error) {
      fileTranscribeLog('aligner.session.create.error', {
        loadMs: Date.now() - start,
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      })
      throw error
    }
  }

  async forcedAlign(wavBuffer: Buffer, text: string): Promise<CharTimestamp[]> {
    const session = await this.getOrCreateSession()
    return forcedAlign(wavBuffer, text, session)
  }

  async forcedAlignSamples(samples: Float32Array, text: string): Promise<CharTimestamp[]> {
    const session = await this.getOrCreateSession()
    return forcedAlignSamples(samples, text, session)
  }
}
