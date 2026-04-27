import { app, BrowserWindow } from 'electron'
import { existsSync, mkdirSync, statSync, unlinkSync } from 'fs'
import { basename, join } from 'path'
import { randomUUID } from 'crypto'
import type {
  AppSettingsData,
  EnhanceStrength,
  FileTranscribeActiveJob,
  FileTranscribeOptions,
  FileTranscribeProgress,
  FileTranscribeStage,
  FileTranscriptionRecord,
  FileTranscribeQueueStatus,
  QueuedFileItem,
  QueuedFileStatus,
  TranscriptSegment,
  TranscriptParagraph
} from '../../shared/types'
import { IPC, LOCAL_LLM_MODEL_ID } from '../../shared/types'
import type { StoreManager } from '../store'
import type { WhisperManager } from './whisper'
import { correctTranscriptionLocal } from '../llm/local-llm'
import { decodeMediaToWav, readWavInfo, readWavSliceAsWav } from './media-decode'
import { enhanceAudio } from './audio-enhancement'
import { groupIntoParagraphs } from './segment-paragrapher'
import {
  REPETITIVE_RUN_PLACEHOLDER_PREFIX,
  collapseRepetitiveRuns,
  filterHallucinatedSegments,
} from './hallucination-filter'
import {
  applyAlignmentToSegments,
  groupSegmentsForAlignment,
  wavBufferToFloat32,
} from './forced-alignment'
import type { ForcedAlignerManager } from './forced-aligner'
import { fileTranscribeLog, memSnapshotMB } from './transcribe-log'

/** Max audio span per wav2vec2 inference call. wav2vec2 attention is O(T²);
 *  longer windows OOM on consumer hardware. WhisperX uses ~30s; we match.
 *  Single segments exceeding this cap are emitted as kind:'skip' windows
 *  (see groupSegmentsForAlignment) and keep Whisper's original timestamps.
 *  Worker isolation (utility process) catches any inference OOM, so
 *  unaligned chunks fall back without killing the app. */
const ALIGNMENT_WINDOW_MS = 30_000
/** Audio sample rate fed to wav2vec2 (and produced by ffmpeg decode). */
const ALIGNMENT_SAMPLE_RATE = 16_000

/** ~5-minute chunks balance whisper memory use and progress granularity. */
const CHUNK_SECONDS = 5 * 60
/** Overlap between consecutive chunks to smooth boundary artifacts. */
const CHUNK_OVERLAP_SECONDS = 2
/** Drop segments whose start is within this distance of a previous chunk's end. */
const OVERLAP_DEDUP_SLACK_MS = 250
/** Hard ceiling per chunk. whisper-turbo on Apple Silicon processes ~5min
 *  audio in ~20–60s; 3 minutes is a very generous stall-detection threshold. */
const PER_CHUNK_STALL_TIMEOUT_MS = 3 * 60 * 1000

const STRENGTH_TO_ATTEN_DB: Record<EnhanceStrength, number> = {
  subtle: 10, weak: 25, medium: 60, strong: 100
}

interface ActiveJob {
  id: string
  fileName: string
  abort: AbortController
  startedAt: number
  lastProgress: FileTranscribeProgress
}

export class FileTranscriptionManager {
  private activeJob: ActiveJob | null = null
  private queue: QueuedFileItem[] = []
  private queueOptions: FileTranscribeOptions | null = null

  constructor(
    private readonly store: StoreManager,
    private readonly whisperManager: WhisperManager,
    private readonly forcedAligner: ForcedAlignerManager,
    private readonly getMainWindow: () => BrowserWindow | null
  ) { }

  isBusy(): boolean {
    return this.activeJob !== null
  }

  getActive(): FileTranscribeActiveJob | null {
    if (!this.activeJob) return null
    return {
      jobId: this.activeJob.id,
      fileName: this.activeJob.fileName,
      lastProgress: this.activeJob.lastProgress
    }
  }

  cancel(jobId?: string): boolean {
    const active = this.activeJob
    if (!active) return false
    if (jobId && active.id !== jobId) return false
    active.abort.abort()
    return true
  }

  // --- Multi-file queue management ---

  /**
   * Enqueue multiple files for sequential transcription.
   * If nothing is currently processing, the first item starts immediately.
   */
  enqueueMulti(
    files: Array<{ path: string; fileName: string; sizeBytes: number }>,
    options: FileTranscribeOptions
  ): QueuedFileItem[] {
    this.queueOptions = options
    const newItems: QueuedFileItem[] = files.map(f => ({
      queueId: randomUUID(),
      path: f.path,
      fileName: f.fileName,
      sizeBytes: f.sizeBytes,
      status: 'pending' as QueuedFileStatus,
      addedAt: new Date().toISOString()
    }))
    this.queue.push(...newItems)
    this.emitQueueChanged()

    // If not currently processing, kick off the first pending item.
    if (!this.activeJob) {
      this.processNextInQueue()
    }

    return newItems
  }

  removeFromQueue(queueId: string): boolean {
    const idx = this.queue.findIndex(q => q.queueId === queueId)
    if (idx === -1) return false
    const item = this.queue[idx]
    // If actively processing, cancel it.
    if (item.status === 'active' && item.jobId) {
      this.cancel(item.jobId)
    }
    if (item.status === 'pending') {
      this.queue.splice(idx, 1)
      this.emitQueueChanged()
    }
    return true
  }

  clearQueue(): void {
    if (this.activeJob) {
      this.activeJob.abort.abort()
    }
    this.queue = []
    this.emitQueueChanged()
  }

  reorderQueue(queueIds: string[]): void {
    // Reorder pending items according to the given order.
    // Active/done/error items keep their position.
    const pendingMap = new Map<string, QueuedFileItem>()
    for (const item of this.queue) {
      if (item.status === 'pending') pendingMap.set(item.queueId, item)
    }

    const reordered: QueuedFileItem[] = []
    // First: non-pending items in original order
    for (const item of this.queue) {
      if (item.status !== 'pending') reordered.push(item)
    }
    // Then: pending items in the new order
    for (const id of queueIds) {
      const item = pendingMap.get(id)
      if (item) reordered.push(item)
    }
    // Any pending items not in queueIds go to the end
    for (const item of this.queue) {
      if (item.status === 'pending' && !queueIds.includes(item.queueId)) {
        reordered.push(item)
      }
    }

    this.queue = reordered
    this.emitQueueChanged()
  }

  getQueueStatus(): FileTranscribeQueueStatus {
    return {
      items: [...this.queue],
      isProcessing: this.activeJob !== null
    }
  }

  private emitQueueChanged(): void {
    const win = this.getMainWindow()
    win?.webContents.send(IPC.FILE_TRANSCRIBE_QUEUE_CHANGED, this.getQueueStatus())
  }

  private processNextInQueue(): void {
    if (this.activeJob) return
    const next = this.queue.find(q => q.status === 'pending')
    if (!next || !this.queueOptions) return

    next.status = 'active'
    const jobId = this.start(next.path, this.queueOptions)
    next.jobId = jobId
    this.emitQueueChanged()
  }

  /**
   * Apply local LLM correction to an already-saved transcription.
   * Corrects each paragraph in place; segments remain raw (they're only used
   * for the `逐句` view and SRT export where fidelity to timing matters more
   * than polished prose).
   */
  startLLMCorrection(recordId: string): string {
    if (this.activeJob) {
      throw new Error('已有任務進行中，請先取消或等待完成。')
    }
    const record = this.store.getFileTranscription(recordId)
    if (!record) throw new Error('找不到該筆轉錄')

    const jobId = randomUUID()
    const abort = new AbortController()
    const seed: FileTranscribeProgress = {
      jobId,
      stage: 'correcting',
      progress: 0,
      elapsedMs: 0,
      message: 'LLM 修正中...'
    }
    this.activeJob = {
      id: jobId,
      fileName: record.sourceFileName,
      abort,
      startedAt: Date.now(),
      lastProgress: seed
    }

    void this.runLLMCorrection(jobId, record, abort.signal).catch(error => {
      console.error('VoiceTypeLocal: LLM correction failed:', error)
    }).finally(() => {
      if (this.activeJob?.id === jobId) this.activeJob = null
    })

    return jobId
  }

  private async runLLMCorrection(
    jobId: string,
    original: FileTranscriptionRecord,
    signal: AbortSignal
  ): Promise<void> {
    const startedAt = Date.now()
    const settings = this.store.getSettings()
    const dictionary = this.store.getDictionary()

    const emitStage = (stage: FileTranscribeStage, extra: Partial<FileTranscribeProgress> = {}): void => {
      this.emit({
        jobId,
        stage,
        progress: extra.progress ?? 0,
        elapsedMs: Date.now() - startedAt,
        ...extra
      })
    }

    try {
      const corrected: TranscriptParagraph[] = []
      for (let i = 0; i < original.paragraphs.length; i++) {
        if (signal.aborted) throw new DOMException('cancelled', 'AbortError')
        const p = original.paragraphs[i]
        const containsPlaceholder = p.text.includes(REPETITIVE_RUN_PLACEHOLDER_PREFIX)
        const hasCJK = /[一-鿿㐀-䶿]/.test(p.text)
        const text = (hasCJK && !containsPlaceholder)
          ? await correctTranscriptionLocal(p.text, settings, dictionary)
          : p.text
        corrected.push({ ...p, text })
        emitStage('correcting', {
          progress: (i + 1) / original.paragraphs.length,
          message: `LLM 修正中 (${i + 1} / ${original.paragraphs.length})`
        })
      }

      const updated: FileTranscriptionRecord = {
        ...original,
        paragraphs: corrected,
        rawText: corrected.map(p => p.text).join('\n\n').trim(),
        llmCorrected: true,
        llmModel: LOCAL_LLM_MODEL_ID,
        timing: {
          ...original.timing,
          llmMs: (original.timing.llmMs ?? 0) + (Date.now() - startedAt),
          totalMs: original.timing.totalMs + (Date.now() - startedAt)
        }
      }

      this.store.replaceFileTranscription(updated)

      this.emit({
        jobId,
        stage: 'done',
        progress: 1,
        elapsedMs: Date.now() - startedAt,
        record: updated
      })
    } catch (error) {
      if (signal.aborted || (error instanceof DOMException && error.name === 'AbortError')) {
        emitStage('cancelled', { progress: 0, message: '已取消' })
      } else {
        emitStage('error', {
          progress: 0,
          error: error instanceof Error ? error.message : String(error),
          message: error instanceof Error ? error.message : String(error)
        })
      }
    }
  }

  /**
   * Start a file transcription job. Runs asynchronously; progress + final
   * result are pushed to the renderer via IPC events.
   */
  start(inputPath: string, options: FileTranscribeOptions): string {
    if (this.activeJob) {
      throw new Error('已有一個檔案正在轉錄中，請先取消或等待完成。')
    }

    const jobId = randomUUID()
    const abort = new AbortController()
    const fileName = basename(inputPath)
    const seedProgress: FileTranscribeProgress = {
      jobId,
      stage: 'preparing',
      progress: 0,
      elapsedMs: 0,
      message: `準備轉錄：${fileName}`
    }
    this.activeJob = {
      id: jobId,
      fileName,
      abort,
      startedAt: Date.now(),
      lastProgress: seedProgress
    }

    void this.run(jobId, inputPath, options, abort.signal).catch(error => {
      console.error('VoiceTypeLocal: file transcription failed:', error)
    }).finally(() => {
      if (this.activeJob?.id === jobId) {
        this.activeJob = null
      }
      // Update queue item status and start next
      this.onJobFinished(jobId)
    })

    return jobId
  }

  private onJobFinished(jobId: string): void {
    const item = this.queue.find(q => q.jobId === jobId)
    if (item && item.status === 'active') {
      const lastProg = this.findLastProgressForJob(jobId)
      if (lastProg?.stage === 'done') {
        item.status = 'done'
      } else if (lastProg?.stage === 'cancelled') {
        item.status = 'cancelled'
      } else if (lastProg?.stage === 'error') {
        item.status = 'error'
        item.error = lastProg.error
      } else {
        item.status = 'done'
      }
      // Auto-remove terminal items so the queue only shows pending/active work.
      // Keep 'error' so the failure stays visible after the toast disappears.
      if (item.status === 'done' || item.status === 'cancelled') {
        const idx = this.queue.indexOf(item)
        if (idx !== -1) this.queue.splice(idx, 1)
      }
    }
    this.emitQueueChanged()

    // Auto-start next pending item
    this.processNextInQueue()
  }

  private findLastProgressForJob(jobId: string): FileTranscribeProgress | null {
    // Check if any recently stored progress matches
    if (this.lastEmittedProgress?.jobId === jobId) return this.lastEmittedProgress
    return null
  }

  private lastEmittedProgress: FileTranscribeProgress | null = null

  private emit(payload: FileTranscribeProgress): void {
    if (this.activeJob?.id === payload.jobId) {
      this.activeJob.lastProgress = payload
    }
    this.lastEmittedProgress = payload
    const win = this.getMainWindow()
    win?.webContents.send(IPC.FILE_TRANSCRIBE_PROGRESS, payload)
  }

  private async run(
    jobId: string,
    inputPath: string,
    options: FileTranscribeOptions,
    signal: AbortSignal
  ): Promise<void> {
    const startedAt = Date.now()
    const tempDir = join(app.getPath('temp'), `vtp-file-${jobId}`)
    mkdirSync(tempDir, { recursive: true })
    const decodedWavPath = join(tempDir, 'audio.wav')

    const emitStage = (
      stage: FileTranscribeStage,
      extra: Partial<FileTranscribeProgress> = {}
    ): void => {
      this.emit({
        jobId,
        stage,
        progress: extra.progress ?? 0,
        elapsedMs: Date.now() - startedAt,
        ...extra
      })
    }

    const bail = (stage: FileTranscribeStage, message: string): void => {
      emitStage(stage, { progress: 0, message, error: message })
    }

    let fileSize = 0
    try {
      fileSize = statSync(inputPath).size
    } catch {
      bail('error', '找不到指定的檔案。')
      this.cleanupTemp(tempDir)
      return
    }

    const fileName = basename(inputPath)
    emitStage('preparing', { message: `準備轉錄：${fileName}` })

    // Resolve whisper model path up front so we fail fast.
    const settings = this.store.getSettings()
    let modelPath: string
    try {
      modelPath = this.whisperManager.requireModelPath(
        settings.customModelFolder || undefined,
        settings.whisperModel
      )
    } catch (error) {
      bail('error', error instanceof Error ? error.message : String(error))
      this.cleanupTemp(tempDir)
      return
    }

    // 1) Decode with ffmpeg.
    const decodeStart = Date.now()
    let durationSeconds = 0
    try {
      emitStage('decoding', { progress: 0, message: '抽取音軌...' })
      const result = await decodeMediaToWav({
        inputPath,
        outputPath: decodedWavPath,
        signal,
        onProgress: p => {
          // Decoding is the first ~10% of the overall job in most cases.
          emitStage('decoding', {
            progress: Math.min(0.1, p * 0.1),
            message: `抽取音軌中 (${Math.round(p * 100)}%)`
          })
        }
      })
      durationSeconds = result.durationSeconds
    } catch (error) {
      if (signal.aborted) {
        emitStage('cancelled', { progress: 0, message: '已取消' })
      } else {
        bail('error', error instanceof Error ? error.message : String(error))
      }
      this.cleanupTemp(tempDir)
      return
    }
    const decodeMs = Date.now() - decodeStart

    // 1.5) Optional audio enhancement: DeepFilterNet denoise + loudnorm.
    //      Each stage is independently togglable from the UI; if both are
    //      off, the whole step is skipped. Failures here are soft — log
    //      and fall back to the original WAV so a busted enhancement step
    //      never breaks transcription.
    let activeWavPath = decodedWavPath
    let enhanceMs: number | null = null
    const { denoise, denoiseStrength, loudnorm } = options.enhance
    const attenDbForRun: number | null = denoise ? STRENGTH_TO_ATTEN_DB[denoiseStrength] : null
    const shouldEnhance = denoise || loudnorm

    if (shouldEnhance) {
      const enhanceStart = Date.now()
      const enhancedPath = join(tempDir, 'audio-enhanced.wav')
      try {
        emitStage('enhancing', { progress: 0.08, message: '音訊增強中...' })
        await enhanceAudio({
          inputWavPath: decodedWavPath,
          outputWavPath: enhancedPath,
          signal,
          attenDb: attenDbForRun,
          runLoudnorm: loudnorm,
          onProgress: (stage, p) => {
            const base = stage === 'denoise' ? 0.08 : 0.10
            emitStage('enhancing', {
              progress: base + p * 0.01,
              message: stage === 'denoise' ? '降噪中...' : '音量正規化中...'
            })
          }
        })
        activeWavPath = enhancedPath
        enhanceMs = Date.now() - enhanceStart
        fileTranscribeLog('enhance.done', {
          jobId, enhanceMs,
          enhance: options.enhance,
          attenDb: attenDbForRun
        })
      } catch (error) {
        if (signal.aborted) {
          emitStage('cancelled', { progress: 0, message: '已取消' })
          this.cleanupTemp(tempDir)
          return
        }
        fileTranscribeLog('enhance.fallback', error instanceof Error ? error : new Error(String(error)))
        // soft fallback: continue with original decoded WAV
      }
    }

    // 2) Chunk & transcribe.
    let segments: TranscriptSegment[] = []
    let asrMs = 0
    const alignmentEnabled = this.forcedAligner.isDownloaded()
    let alignedChunks = 0
    let failedAlignmentChunks = 0
    try {
      const wavInfo = readWavInfo(activeWavPath)
      const chunks = planChunks(durationSeconds, CHUNK_SECONDS, CHUNK_OVERLAP_SECONDS)
      const asrStart = Date.now()
      fileTranscribeLog('job.start', {
        jobId,
        fileName,
        durationSeconds,
        totalChunks: chunks.length,
        wavInfo: {
          sampleRate: wavInfo.sampleRate,
          channels: wavInfo.channels,
          dataBytes: wavInfo.dataBytes
        }
      })

      for (let i = 0; i < chunks.length; i++) {
        if (signal.aborted) throw new DOMException('cancelled', 'AbortError')

        const chunk = chunks[i]
        const chunkWav = readWavSliceAsWav(activeWavPath, wavInfo, chunk.startSec, chunk.endSec)
        fileTranscribeLog('chunk.start', {
          jobId,
          chunk: i + 1,
          total: chunks.length,
          startSec: chunk.startSec,
          endSec: chunk.endSec,
          wavBytes: chunkWav.length
        })

        emitStage('transcribing', {
          progress: 0.1 + (i / chunks.length) * 0.8,
          chunkIndex: i + 1,
          totalChunks: chunks.length,
          processedAudioMs: Math.round(chunk.startSec * 1000),
          totalAudioMs: Math.round(durationSeconds * 1000),
          etaMs: estimateEta(Date.now() - asrStart, i, chunks.length),
          message: `辨識中 (${i + 1} / ${chunks.length})`
        })

        const chunkStart = Date.now()
        const stallController = new AbortController()
        const stallTimer = setTimeout(() => {
          fileTranscribeLog('chunk.stall', { jobId, chunk: i + 1, stallMs: PER_CHUNK_STALL_TIMEOUT_MS })
          stallController.abort(new Error(
            `Chunk ${i + 1} 超過 ${Math.round(PER_CHUNK_STALL_TIMEOUT_MS / 1000)} 秒未回應，判定為 Whisper server 卡住。`
          ))
        }, PER_CHUNK_STALL_TIMEOUT_MS)

        const combinedSignal = AbortSignal.any([signal, stallController.signal])

        let chunkSegments: TranscriptSegment[] = []
        try {
          const result = await this.whisperManager.transcribeFileWithSegments(
            chunkWav,
            modelPath,
            settings.whisperComputeType,
            combinedSignal
          )
          chunkSegments = result.segments
        } catch (error) {
          if (stallController.signal.aborted && !signal.aborted) {
            throw stallController.signal.reason instanceof Error
              ? stallController.signal.reason
              : new Error(String(stallController.signal.reason))
          }
          throw error
        } finally {
          clearTimeout(stallTimer)
        }
        const chunkMs = Date.now() - chunkStart
        fileTranscribeLog('chunk.done', {
          jobId,
          chunk: i + 1,
          chunkMs,
          segmentCount: chunkSegments.length
        })

        // Forced-alignment pass: re-time chunkSegments using wav2vec2.
        // Operates on chunk-local timestamps (before global offset is applied).
        // wav2vec2 attention is O(T²) so we cannot feed the whole 5-min chunk
        // at once — split into ≤30s windows and align per window.
        // Failures (any window) fall back to whisper's original timestamps
        // for the entire chunk.
        if (alignmentEnabled && chunkSegments.length > 0) {
          const alignChunkStart = Date.now()
          fileTranscribeLog('alignment.chunk.start', {
            jobId,
            chunk: i + 1,
            segmentCount: chunkSegments.length,
            totalChars: chunkSegments.reduce((s, x) => s + Array.from(x.text).length, 0),
            mem: memSnapshotMB(),
          })
          try {
            const samples = wavBufferToFloat32(chunkWav)
            const windows = groupSegmentsForAlignment(chunkSegments, ALIGNMENT_WINDOW_MS)
            fileTranscribeLog('alignment.chunk.windows', {
              jobId,
              chunk: i + 1,
              windowCount: windows.length,
              chunkSamples: samples.length,
            })

            const realigned: TranscriptSegment[] = []
            for (let w = 0; w < windows.length; w++) {
              const window = windows[w]

              if (window.kind === 'skip') {
                fileTranscribeLog('alignment.window.skip', {
                  jobId,
                  chunk: i + 1,
                  window: w + 1,
                  reason: 'segment exceeds maxWindowMs',
                  segmentCount: window.segments.length,
                  segmentSpanMs: window.segments[0].endMs - window.segments[0].startMs,
                  textPreview: window.segments[0].text.slice(0, 30),
                })
                realigned.push(...window.segments)
                continue
              }

              const startSample = Math.max(0, Math.round(window.startMs / 1000 * ALIGNMENT_SAMPLE_RATE))
              const endSample = Math.min(samples.length, Math.round(window.endMs / 1000 * ALIGNMENT_SAMPLE_RATE))
              const slice = samples.subarray(startSample, endSample)
              const text = window.segments.map(s => s.text).join('')

              fileTranscribeLog('alignment.window.infer.start', {
                jobId,
                chunk: i + 1,
                window: w + 1,
                of: windows.length,
                windowMs: { start: window.startMs, end: window.endMs },
                samples: slice.length,
                segmentCount: window.segments.length,
                charCount: Array.from(text).length,
                textPreview: text.slice(0, 30),
                mem: memSnapshotMB(),
              })
              const winStart = Date.now()

              const charTimes = await this.forcedAligner.forcedAlignSamples(slice, text)

              fileTranscribeLog('alignment.window.infer.done', {
                jobId,
                chunk: i + 1,
                window: w + 1,
                inferMs: Date.now() - winStart,
                charsAligned: charTimes.length,
                mem: memSnapshotMB(),
              })

              const shifted = charTimes.map(ct => ({
                char: ct.char,
                startMs: ct.startMs + window.startMs,
                endMs: ct.endMs + window.startMs,
              }))
              realigned.push(...applyAlignmentToSegments(window.segments, shifted))
            }
            chunkSegments = realigned
            alignedChunks++
            fileTranscribeLog('alignment.chunk.done', {
              jobId,
              chunk: i + 1,
              alignChunkMs: Date.now() - alignChunkStart,
              segmentCount: chunkSegments.length,
            })
          } catch (error) {
            fileTranscribeLog('alignment.chunk.fallback', {
              jobId,
              chunk: i + 1,
              alignChunkMs: Date.now() - alignChunkStart,
              error: error instanceof Error ? error.message : String(error),
              stack: error instanceof Error ? error.stack : undefined,
              mem: memSnapshotMB(),
            })
            failedAlignmentChunks++
          }
        } else if (alignmentEnabled) {
          // empty chunk: nothing to align, count as success (no fallback)
          alignedChunks++
        }

        const offsetMs = Math.round(chunk.startSec * 1000)
        const globalized = chunkSegments.map(seg => ({
          startMs: seg.startMs + offsetMs,
          endMs: seg.endMs + offsetMs,
          text: seg.text
        }))

        segments = mergeWithDedup(segments, globalized)

        emitStage('transcribing', {
          progress: 0.1 + ((i + 1) / chunks.length) * 0.8,
          chunkIndex: i + 1,
          totalChunks: chunks.length,
          processedAudioMs: Math.round(chunk.endSec * 1000),
          totalAudioMs: Math.round(durationSeconds * 1000),
          etaMs: estimateEta(Date.now() - asrStart, i + 1, chunks.length)
        })
      }

      asrMs = Date.now() - asrStart
      fileTranscribeLog('asr.done', { jobId, asrMs, totalSegments: segments.length })
    } catch (error) {
      fileTranscribeLog('asr.error', error instanceof Error ? error : new Error(String(error)))
      if (signal.aborted || (error instanceof DOMException && error.name === 'AbortError')) {
        emitStage('cancelled', { progress: 0, message: '已取消' })
      } else {
        bail('error', error instanceof Error ? error.message : String(error))
      }
      this.cleanupTemp(tempDir)
      return
    }

    // 3a) Filter hallucinated segments (YouTube-subtitle residue, repeated-token
    //     loops, etc.) that whisper produces during silence/music.
    const preFilterCount = segments.length
    segments = filterHallucinatedSegments(segments)
    if (segments.length < preFilterCount) {
      fileTranscribeLog('hallucination-filter', {
        jobId,
        before: preFilterCount,
        after: segments.length,
        removed: preFilterCount - segments.length
      })
    }

    // 3b) Collapse cross-segment decoder loops (Layer 3 safety net).
    //     Runs after single-segment filter so its drops don't break runs.
    const collapseResult = collapseRepetitiveRuns(segments)
    segments = collapseResult.segments
    if (collapseResult.collapsedRuns.length > 0) {
      fileTranscribeLog('repetitive-run-collapsed', {
        jobId,
        collapsedRuns: collapseResult.collapsedRuns,
      })
    }

    // 4) Paragraph grouping (pure transform).
    let paragraphs: TranscriptParagraph[] = groupIntoParagraphs(segments)

    // 5) Optional LLM correction — per paragraph, to keep prompt size small.
    let llmMs: number | null = null
    let llmModel: string | null = null
    if (options.useLLMCorrection && paragraphs.length > 0) {
      const llmStart = Date.now()
      try {
        emitStage('correcting', { progress: 0.9, message: 'LLM 修正中...' })
        const dictionary = this.store.getDictionary()
        const corrected: TranscriptParagraph[] = []
        for (let i = 0; i < paragraphs.length; i++) {
          if (signal.aborted) throw new DOMException('cancelled', 'AbortError')
          const p = paragraphs[i]
          const containsPlaceholder = p.text.includes(REPETITIVE_RUN_PLACEHOLDER_PREFIX)
          const hasCJK = /[一-鿿㐀-䶿]/.test(p.text)
          const text = (hasCJK && !containsPlaceholder)
            ? await correctTranscriptionLocal(p.text, settings, dictionary)
            : p.text
          corrected.push({ ...p, text })
          emitStage('correcting', {
            progress: 0.9 + (0.08 * (i + 1)) / paragraphs.length,
            message: `LLM 修正中 (${i + 1} / ${paragraphs.length})`
          })
        }
        paragraphs = corrected
        llmModel = LOCAL_LLM_MODEL_ID
      } catch (error) {
        if (signal.aborted || (error instanceof DOMException && error.name === 'AbortError')) {
          emitStage('cancelled', { progress: 0, message: '已取消' })
          this.cleanupTemp(tempDir)
          return
        }
        // LLM failures are non-fatal: fall back to uncorrected text.
        console.warn('VoiceTypeLocal: LLM correction failed for file transcription:', error)
      }
      llmMs = Date.now() - llmStart
    }

    // 6) Finalize & persist.
    emitStage('finalizing', { progress: 0.98, message: '儲存中...' })
    const rawText = paragraphs.map(p => p.text).join('\n\n').trim()

    // Aggregate per-chunk alignment outcomes into a single record-level status.
    let alignmentStatus: 'aligned' | 'partial' | 'fallback'
    if (!alignmentEnabled) {
      alignmentStatus = 'fallback'
    } else if (failedAlignmentChunks === 0 && alignedChunks > 0) {
      alignmentStatus = 'aligned'
    } else if (alignedChunks > 0) {
      alignmentStatus = 'partial'
    } else {
      alignmentStatus = 'fallback'
    }

    let audioFileName: string | null = null
    try {
      audioFileName = await this.store.saveFileTranscriptionAudio(jobId, activeWavPath)
    } catch (error) {
      console.warn('VoiceTypeLocal: failed to keep decoded audio:', error)
    }

    const record: FileTranscriptionRecord = {
      id: jobId,
      sourceFileName: fileName,
      sourceFileSizeBytes: fileSize,
      durationSeconds,
      rawText,
      segments,
      paragraphs,
      outputFormat: options.outputFormat,
      whisperModel: `${settings.whisperModel}-${settings.whisperComputeType}-server`,
      llmCorrected: llmMs !== null,
      llmModel,
      audioFileName,
      alignmentStatus,
      enhance: enhanceMs !== null ? options.enhance : undefined,
      createdAt: new Date().toISOString(),
      timing: {
        decodeMs,
        enhanceMs,
        asrMs,
        llmMs,
        totalMs: Date.now() - startedAt
      }
    }

    this.store.addFileTranscription(record)

    this.emit({
      jobId,
      stage: 'done',
      progress: 1,
      elapsedMs: Date.now() - startedAt,
      record
    })

    this.cleanupTemp(tempDir)
  }

  private cleanupTemp(tempDir: string): void {
    try {
      for (const name of ['audio.wav', 'audio-enhanced.wav']) {
        const path = join(tempDir, name)
        if (existsSync(path)) unlinkSync(path)
      }
      // Leave the directory; OS cleans temp at reboot. Best-effort rmdir:
      try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { rmdirSync } = require('fs') as typeof import('fs')
        rmdirSync(tempDir)
      } catch {
        // non-empty or already gone
      }
    } catch {
      // ignore cleanup errors
    }
  }
}

// --- Pure helpers (unit-tested) ---

export interface ChunkPlanEntry {
  startSec: number
  endSec: number
}

/**
 * Split an `durationSec`-long audio into N-second chunks with a small overlap.
 * The last chunk extends to the end of the audio; overlap is only used between
 * consecutive chunks, not beyond the end.
 */
export function planChunks(
  durationSec: number,
  chunkSec: number,
  overlapSec: number
): ChunkPlanEntry[] {
  if (durationSec <= 0) return []
  if (durationSec <= chunkSec) {
    return [{ startSec: 0, endSec: durationSec }]
  }

  const out: ChunkPlanEntry[] = []
  const step = Math.max(1, chunkSec - overlapSec)
  let start = 0
  while (start < durationSec) {
    const end = Math.min(durationSec, start + chunkSec)
    out.push({ startSec: start, endSec: end })
    if (end >= durationSec) break
    start += step
  }
  return out
}

/**
 * Merge new chunk segments into the growing segment list, dropping any that
 * start before the last accepted segment's end (minus a slack window).
 */
export function mergeWithDedup(
  existing: TranscriptSegment[],
  incoming: TranscriptSegment[]
): TranscriptSegment[] {
  if (existing.length === 0) return [...incoming]
  const out = [...existing]
  const cutoff = out[out.length - 1].endMs - OVERLAP_DEDUP_SLACK_MS
  for (const seg of incoming) {
    if (seg.startMs < cutoff) continue
    out.push(seg)
  }
  return out
}

function estimateEta(elapsedMs: number, chunksDone: number, totalChunks: number): number | undefined {
  if (chunksDone <= 0 || totalChunks <= 0) return undefined
  const perChunk = elapsedMs / chunksDone
  return Math.round(perChunk * (totalChunks - chunksDone))
}
