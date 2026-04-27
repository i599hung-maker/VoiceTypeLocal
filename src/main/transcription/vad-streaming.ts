import { randomUUID } from 'crypto'
import type { LiveTranscriptSegment } from '../../shared/types'
import { StreamingResampler } from '../audio/resampler'
import { SileroVAD } from './silero-vad'

export interface VadSchedulerOptions {
  /** Sample rate of incoming chunks from the recorder (e.g. 48000 on macOS). */
  inputSampleRateHz: number
  /** Pack 16kHz Float32 samples into a 16kHz WAV buffer for whisper. */
  buildWav: (samples: Float32Array, sampleRateHz: number) => Buffer
  /** Send WAV to whisper-server, resolve to plain text. Serialised by scheduler. */
  transcribe: (wavBuffer: Buffer) => Promise<string>
  onSegment: (segment: LiveTranscriptSegment) => void
  onError: (error: Error) => void

  // ---- VAD tuning (sane defaults; not yet exposed in UI) ----
  /** Frames with speechProb >= this count as speech. Silero default 0.5. */
  speechThreshold?: number
  /** ms of trailing silence required before we close a speech segment. */
  silenceHangoverMs?: number
  /** ms of recent silence prepended to a segment so we don't clip leading consonants. */
  preRollMs?: number
  /** Hard cap on a single utterance — force-flushes ongoing speech beyond this. */
  maxUtteranceMs?: number
  /** Minimum utterance length actually sent to whisper. Drops cough/click blips. */
  minUtteranceMs?: number
}

const DEFAULT_OPTS = {
  speechThreshold: 0.5,
  silenceHangoverMs: 600,
  preRollMs: 320,
  maxUtteranceMs: 20_000,
  minUtteranceMs: 320
}

/**
 * VAD-driven streaming scheduler. Consumes raw recorder PCM chunks, runs
 * Silero VAD on 32ms 16kHz frames, and emits one whisper-ready utterance
 * per natural speech burst (silence boundary OR forced max-duration cap).
 *
 * Compared to the disjoint-window scheduler, this avoids cutting words
 * mid-syllable and feeds whisper natural-length utterances (closer to its
 * 30s native context), so transcripts match push-to-talk quality much
 * better. Latency varies with speech rhythm — first text appears after the
 * speaker's first natural pause + whisper inference time.
 */
export class VadDrivenScheduler {
  private readonly opts: Required<Omit<VadSchedulerOptions, 'inputSampleRateHz' | 'buildWav' | 'transcribe' | 'onSegment' | 'onError'>> & VadSchedulerOptions
  private readonly resampler: StreamingResampler
  private readonly vad: SileroVAD

  /** 16kHz Float32 samples not yet sliced into a 512-sample VAD frame. */
  private leftover: Float32Array = new Float32Array(0)
  /** Active speech accumulator (16kHz). */
  private speechBuf: Float32Array[] = []
  private speechSampleCount = 0
  /** Pre-roll ring buffer (16kHz) — last preRollMs of silence frames. */
  private preRoll: Float32Array[] = []
  private preRollSampleCount = 0
  private readonly preRollMaxSamples: number
  private readonly silenceFramesToClose: number
  private readonly minUtteranceSamples: number
  private readonly maxUtteranceSamples: number

  /** State machine. */
  private inSpeech = false
  /** Number of consecutive silence frames seen WHILE in speech. */
  private silenceFramesSinceSpeech = 0

  /** Total source seconds processed (for segment timestamps). */
  private totalInputSeconds = 0
  /** Position in the 16kHz stream (samples) where the active speech started. */
  private speechStartSample = 0
  /** Total 16kHz samples emitted from resampler (running tally). */
  private totalOutputSamples = 0


  /**
   * Recorder fires chunks synchronously but VAD inference is async, so we
   * queue raw chunks and drain them serially. Without this, two chunks
   * arriving close together would interleave VAD calls and corrupt the
   * speech accumulator + LSTM state.
   */
  private chunkQueue: Buffer[] = []
  private draining = false

  /** Concurrency: only one whisper transcribe in flight at a time. */
  private transcribeBusy = false
  /** Queue of finalised utterances waiting for whisper to free up. */
  private pendingUtterances: PendingUtterance[] = []
  /** Set true on stop(); blocks new audio and triggers final drain. */
  private stopped = false
  /** Only set after stop(): resolved when the queue drains. */
  private finalResolver: ((value: { totalSeconds: number }) => void) | null = null

  constructor(opts: VadSchedulerOptions, vad: SileroVAD) {
    this.opts = { ...DEFAULT_OPTS, ...opts }
    this.resampler = new StreamingResampler(opts.inputSampleRateHz, SileroVAD.SAMPLE_RATE)
    this.vad = vad
    this.preRollMaxSamples = msTo16kSamples(this.opts.preRollMs)
    this.silenceFramesToClose = Math.max(1, Math.round(this.opts.silenceHangoverMs / SileroVAD.FRAME_MS))
    this.minUtteranceSamples = msTo16kSamples(this.opts.minUtteranceMs)
    this.maxUtteranceSamples = msTo16kSamples(this.opts.maxUtteranceMs)
  }

  /**
   * Feed one recorder chunk (Int16 LE PCM) at the input sample rate.
   * Returns immediately; the chunk is queued and drained serially in the
   * background to preserve VAD state ordering.
   */
  accept(chunk: Buffer): void {
    if (this.stopped) return
    this.chunkQueue.push(chunk)
    if (!this.draining) {
      void this.drain()
    }
  }

  private async drain(): Promise<void> {
    this.draining = true
    try {
      while (this.chunkQueue.length > 0) {
        const chunk = this.chunkQueue.shift()!
        await this.processChunk(chunk)
      }
    } finally {
      this.draining = false
      // If stop() is waiting and we've drained everything, give it a chance.
      this.maybeResolveFinal()
    }
  }

  private async processChunk(chunk: Buffer): Promise<void> {
    // Convert int16 LE → float32 [-1, 1].
    const float = int16ToFloat32(chunk)
    this.totalInputSeconds += float.length / this.opts.inputSampleRateHz

    // Resample to 16kHz (no-op when input already 16kHz).
    const at16k = this.resampler.process(float)
    if (at16k.length === 0) return

    // Concatenate leftover + new at16k, then slice into 512-sample VAD frames.
    let buffer: Float32Array
    if (this.leftover.length === 0) {
      buffer = at16k
    } else {
      buffer = new Float32Array(this.leftover.length + at16k.length)
      buffer.set(this.leftover, 0)
      buffer.set(at16k, this.leftover.length)
    }

    let cursor = 0
    while (buffer.length - cursor >= SileroVAD.FRAME_SIZE) {
      const frame = buffer.subarray(cursor, cursor + SileroVAD.FRAME_SIZE)
      cursor += SileroVAD.FRAME_SIZE
      await this.handleFrame(frame)
    }
    this.leftover = cursor === 0 ? buffer : buffer.slice(cursor)
  }

  private async handleFrame(frame: Float32Array): Promise<void> {
    // The frame is owned by the caller's buffer; copy before letting Silero
    // hold a reference, in case the underlying ArrayBuffer gets reused.
    const owned = new Float32Array(frame)

    let speechProb: number
    try {
      speechProb = await this.vad.process(owned)
    } catch (err) {
      this.opts.onError(err instanceof Error ? err : new Error(String(err)))
      return
    }
    const isSpeech = speechProb >= this.opts.speechThreshold
    this.totalOutputSamples += SileroVAD.FRAME_SIZE

    if (this.inSpeech) {
      this.speechBuf.push(owned)
      this.speechSampleCount += SileroVAD.FRAME_SIZE
      if (isSpeech) {
        this.silenceFramesSinceSpeech = 0
      } else {
        this.silenceFramesSinceSpeech += 1
        if (this.silenceFramesSinceSpeech >= this.silenceFramesToClose) {
          this.closeSpeech(false)
        }
      }
      // Force-flush very long utterances so whisper doesn't choke on >30s.
      if (this.speechSampleCount >= this.maxUtteranceSamples) {
        this.closeSpeech(true)
      }
    } else {
      // In silence: maintain pre-roll ring buffer.
      this.preRoll.push(owned)
      this.preRollSampleCount += SileroVAD.FRAME_SIZE
      while (this.preRollSampleCount > this.preRollMaxSamples && this.preRoll.length > 0) {
        const dropped = this.preRoll.shift()!
        this.preRollSampleCount -= dropped.length
      }
      if (isSpeech) {
        // Transition: silence → speech. Adopt pre-roll as the leading edge
        // of the new utterance so we don't clip the first phoneme.
        this.inSpeech = true
        this.silenceFramesSinceSpeech = 0
        this.speechStartSample = this.totalOutputSamples - this.preRollSampleCount - SileroVAD.FRAME_SIZE
        this.speechBuf = [...this.preRoll, owned]
        this.speechSampleCount = this.preRollSampleCount + SileroVAD.FRAME_SIZE
        this.preRoll = []
        this.preRollSampleCount = 0
        console.log(`[live VAD] silence→SPEECH at ${(this.speechStartSample / SileroVAD.SAMPLE_RATE).toFixed(2)}s (prob=${speechProb.toFixed(3)})`)
      }
    }
  }

  /**
   * Finalise the current speech accumulator and queue it for whisper.
   * `forced` indicates this was a max-duration cap rather than a silence boundary —
   * after a forced flush we stay in speech and start a fresh accumulator.
   */
  private closeSpeech(forced: boolean): void {
    if (this.speechSampleCount < this.minUtteranceSamples) {
      // Too short; drop it (likely cough/click). But still leave the state.
      console.log(`[live VAD] dropping short utterance (${(this.speechSampleCount / SileroVAD.SAMPLE_RATE).toFixed(2)}s < min)`)
      this.speechBuf = []
      this.speechSampleCount = 0
      if (!forced) {
        this.inSpeech = false
        this.silenceFramesSinceSpeech = 0
      }
      return
    }

    const samples = concat(this.speechBuf, this.speechSampleCount)
    const startSec = this.speechStartSample / SileroVAD.SAMPLE_RATE
    const endSec = startSec + samples.length / SileroVAD.SAMPLE_RATE
    console.log(`[live VAD] queue utterance ${forced ? '(FORCED max-cap)' : ''} ${startSec.toFixed(2)}-${endSec.toFixed(2)}s (${(endSec - startSec).toFixed(2)}s) — pending=${this.pendingUtterances.length + 1}`)

    this.pendingUtterances.push({ samples, startSec, endSec })
    this.speechBuf = []
    this.speechSampleCount = 0

    if (forced) {
      // Stay in speech, anchor next utterance at the boundary.
      this.speechStartSample = this.totalOutputSamples
      this.silenceFramesSinceSpeech = 0
    } else {
      this.inSpeech = false
      this.silenceFramesSinceSpeech = 0
    }

    this.dispatchNext()
  }

  private dispatchNext(): void {
    if (this.transcribeBusy) return
    const next = this.pendingUtterances.shift()
    if (!next) {
      this.maybeResolveFinal()
      return
    }
    this.transcribeBusy = true
    const wav = this.opts.buildWav(next.samples, SileroVAD.SAMPLE_RATE)
    const t0 = Date.now()
    void this.opts.transcribe(wav)
      .then(text => {
        const trimmed = text.trim()
        const ms = Date.now() - t0
        if (trimmed) {
          console.log(`[live VAD] whisper ok in ${ms}ms — "${trimmed.slice(0, 60)}${trimmed.length > 60 ? '…' : ''}"`)
          this.opts.onSegment({
            id: randomUUID(),
            startSec: next.startSec,
            endSec: next.endSec,
            text: trimmed
          })
        } else {
          console.log(`[live VAD] whisper returned empty in ${ms}ms (utterance ${next.startSec.toFixed(2)}-${next.endSec.toFixed(2)}s, ${next.samples.length} samples)`)
        }
      })
      .catch(err => {
        const ms = Date.now() - t0
        console.log(`[live VAD] whisper FAILED in ${ms}ms:`, err)
        this.opts.onError(err instanceof Error ? err : new Error(String(err)))
      })
      .finally(() => {
        this.transcribeBusy = false
        this.dispatchNext()
      })
  }

  /**
   * Mark the session done. Drains in-order: chunk queue → in-flight VAD →
   * residual speech accumulator → pending whisper jobs.
   */
  async stop(): Promise<{ totalSeconds: number }> {
    if (this.stopped) {
      return { totalSeconds: this.totalInputSeconds }
    }
    this.stopped = true

    // Wait for any in-progress drain to finish processing already-queued chunks.
    while (this.draining || this.chunkQueue.length > 0) {
      await new Promise<void>(r => setTimeout(r, 5))
    }

    // Flush whatever's in the speech accumulator as a final utterance.
    if (this.inSpeech && this.speechSampleCount > 0) {
      this.closeSpeech(false)
    }

    if (!this.transcribeBusy && this.pendingUtterances.length === 0) {
      return { totalSeconds: this.totalInputSeconds }
    }

    return new Promise(resolve => {
      this.finalResolver = resolve
    })
  }

  private maybeResolveFinal(): void {
    if (
      this.stopped &&
      !this.draining &&
      this.chunkQueue.length === 0 &&
      !this.transcribeBusy &&
      this.pendingUtterances.length === 0 &&
      this.finalResolver
    ) {
      const r = this.finalResolver
      this.finalResolver = null
      r({ totalSeconds: this.totalInputSeconds })
    }
  }
}

interface PendingUtterance {
  samples: Float32Array
  startSec: number
  endSec: number
}

function int16ToFloat32(buffer: Buffer): Float32Array {
  const len = buffer.byteLength / 2
  const int16 = new Int16Array(buffer.buffer, buffer.byteOffset, len)
  const out = new Float32Array(len)
  for (let i = 0; i < len; i++) out[i] = int16[i] / 32768.0
  return out
}

function msTo16kSamples(ms: number): number {
  return Math.round((ms / 1000) * SileroVAD.SAMPLE_RATE)
}

function concat(parts: Float32Array[], total: number): Float32Array {
  const out = new Float32Array(total)
  let offset = 0
  for (const p of parts) {
    out.set(p, offset)
    offset += p.length
  }
  return out
}
