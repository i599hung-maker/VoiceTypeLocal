import { randomUUID } from 'crypto'
import type { LiveTranscriptSegment } from '../../shared/types'

export interface StreamingSchedulerOptions {
  /**
   * Target window length in seconds. The scheduler emits one segment per
   * window — i.e. text appears at this cadence under steady-state load.
   * If whisper falls behind, accumulated audio carries over into the next
   * flush so no audio is dropped, but text falls behind real-time.
   */
  windowSeconds: number
  /**
   * Convert raw mono Float32 samples + capture rate into a 16kHz WAV buffer
   * suitable for whisper-server. Inject the existing WhisperManager helper
   * so streaming.ts stays free of WAV/resampling concerns.
   */
  buildWav: (samples: Float32Array, sampleRateHz: number) => Buffer
  /**
   * Send the WAV to whisper and resolve to plain transcribed text. Called
   * once per window; serialised by the scheduler.
   */
  transcribe: (wavBuffer: Buffer) => Promise<string>
  /** Called when a non-empty segment is produced by a window flush. */
  onSegment: (segment: LiveTranscriptSegment) => void
  /** Called when a window flush fails. The scheduler keeps running. */
  onError: (error: Error) => void
}

/**
 * Disjoint-window streaming scheduler.
 *
 * Each `accept(chunk)` call appends 16-bit LE PCM. Once the accumulated
 * audio exceeds `windowSeconds`, a window is shipped to whisper. Windows
 * do not overlap, so each transcribed window becomes one stable segment —
 * no reconciliation needed. Trade-off: words straddling a window edge can
 * be cut. Acceptable for v1; future versions can switch to overlap +
 * text-based deduplication once needed.
 */
export class StreamingScheduler {
  private readonly opts: StreamingSchedulerOptions
  private chunks: Buffer[] = []
  private accumulatedSamples = 0
  private totalSamples = 0
  private chunkSampleRate: number | null = null
  private windowSamples: number | null = null
  private nextSegmentStartSec = 0
  private busy = false
  private finalRequested = false
  private finalResolver: (() => void) | null = null
  private stopped = false

  constructor(opts: StreamingSchedulerOptions) {
    this.opts = opts
  }

  accept(chunk: Buffer, sampleRateHz: number): void {
    if (this.stopped) return
    if (this.chunkSampleRate === null) {
      this.chunkSampleRate = sampleRateHz
      this.windowSamples = Math.max(1, Math.round(this.opts.windowSeconds * sampleRateHz))
    }
    const numSamples = chunk.byteLength / 2
    this.chunks.push(chunk)
    this.accumulatedSamples += numSamples
    this.totalSamples += numSamples
    this.flushIfReady()
  }

  /**
   * Mark the session done. Any audio still buffered (even less than a full
   * window) is flushed as a final partial segment. Resolves after the last
   * window's transcribe call settles.
   */
  stop(): Promise<{ totalSeconds: number }> {
    if (this.stopped) {
      return Promise.resolve({ totalSeconds: this.totalSeconds() })
    }
    this.stopped = true
    if (!this.busy && this.chunks.length === 0) {
      return Promise.resolve({ totalSeconds: this.totalSeconds() })
    }
    return new Promise(resolve => {
      this.finalRequested = true
      this.finalResolver = () => resolve({ totalSeconds: this.totalSeconds() })
      this.flushIfReady()
    })
  }

  private totalSeconds(): number {
    if (this.chunkSampleRate === null) return 0
    return this.totalSamples / this.chunkSampleRate
  }

  private flushIfReady(): void {
    if (this.busy) return
    if (this.windowSamples === null) {
      this.maybeResolveFinal()
      return
    }
    if (this.chunks.length === 0) {
      this.maybeResolveFinal()
      return
    }
    if (!this.finalRequested && this.accumulatedSamples < this.windowSamples) {
      return
    }

    const sampleRate = this.chunkSampleRate as number
    this.busy = true
    const chunksToFlush = this.chunks
    this.chunks = []
    const samplesInFlush = this.accumulatedSamples
    this.accumulatedSamples = 0
    const startSec = this.nextSegmentStartSec
    const endSec = startSec + samplesInFlush / sampleRate
    this.nextSegmentStartSec = endSec

    const samples = chunksToFloat32(chunksToFlush)
    const wav = this.opts.buildWav(samples, sampleRate)

    void this.opts.transcribe(wav)
      .then(text => {
        const trimmed = text.trim()
        if (trimmed) {
          this.opts.onSegment({
            id: randomUUID(),
            startSec,
            endSec,
            text: trimmed
          })
        }
      })
      .catch(err => {
        this.opts.onError(err instanceof Error ? err : new Error(String(err)))
      })
      .finally(() => {
        this.busy = false
        // After each window completes, re-check: another full window may have
        // accumulated, or we may need to finalize.
        this.flushIfReady()
      })
  }

  private maybeResolveFinal(): void {
    if (this.finalRequested && !this.busy && this.chunks.length === 0) {
      this.finalRequested = false
      const r = this.finalResolver
      this.finalResolver = null
      if (r) r()
    }
  }
}

function chunksToFloat32(chunks: Buffer[]): Float32Array {
  const totalSamples = chunks.reduce((acc, c) => acc + c.byteLength / 2, 0)
  const out = new Float32Array(totalSamples)
  let offset = 0
  for (const chunk of chunks) {
    const int16 = new Int16Array(chunk.buffer, chunk.byteOffset, chunk.byteLength / 2)
    for (let i = 0; i < int16.length; i++) {
      out[offset++] = int16[i] / 32768.0
    }
  }
  return out
}
