import { describe, it, expect, vi } from 'vitest'
import { StreamingScheduler } from '../../src/main/transcription/streaming'
import type { LiveTranscriptSegment } from '../../src/shared/types'

const SAMPLE_RATE = 16_000
const BYTES_PER_SAMPLE = 2

/** Make a PCM16 LE buffer of `samples` zero-filled samples. */
function pcmChunk(samples: number): Buffer {
  return Buffer.alloc(samples * BYTES_PER_SAMPLE)
}

/** Trivial stub for the WAV builder — streaming.ts treats the result opaquely. */
const noopBuildWav = (samples: Float32Array, sampleRateHz: number): Buffer => {
  return Buffer.from(`wav:${samples.length}@${sampleRateHz}`)
}

/** Yield to microtasks so a previously-scheduled transcribe can finish. */
const waitMicrotasks = async () => {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

describe('StreamingScheduler', () => {
  it('emits one segment per filled window', async () => {
    const segments: LiveTranscriptSegment[] = []
    let counter = 0
    const transcribe = vi.fn(async () => {
      counter += 1
      return `text-${counter}`
    })
    const scheduler = new StreamingScheduler({
      windowSeconds: 1,
      buildWav: noopBuildWav,
      transcribe,
      onSegment: (s) => segments.push(s),
      onError: () => { /* swallow for test */ }
    })

    // Two full seconds at 16kHz = 2 windows
    scheduler.accept(pcmChunk(SAMPLE_RATE), SAMPLE_RATE)
    scheduler.accept(pcmChunk(SAMPLE_RATE), SAMPLE_RATE)

    await scheduler.stop()

    expect(transcribe).toHaveBeenCalledTimes(2)
    expect(segments).toHaveLength(2)
    expect(segments[0].text).toBe('text-1')
    expect(segments[1].text).toBe('text-2')
  })

  it('flushes a final partial window on stop', async () => {
    const segments: LiveTranscriptSegment[] = []
    const scheduler = new StreamingScheduler({
      windowSeconds: 1,
      buildWav: noopBuildWav,
      transcribe: async () => 'partial',
      onSegment: (s) => segments.push(s),
      onError: () => { /* ignore */ }
    })

    // Half a second — short of a window
    scheduler.accept(pcmChunk(SAMPLE_RATE / 2), SAMPLE_RATE)

    await scheduler.stop()

    expect(segments).toHaveLength(1)
    expect(segments[0].text).toBe('partial')
    expect(segments[0].startSec).toBeCloseTo(0, 5)
    expect(segments[0].endSec).toBeCloseTo(0.5, 5)
  })

  it('drops empty transcriptions (no segment emitted)', async () => {
    const segments: LiveTranscriptSegment[] = []
    const scheduler = new StreamingScheduler({
      windowSeconds: 1,
      buildWav: noopBuildWav,
      transcribe: async () => '   ', // whitespace only
      onSegment: (s) => segments.push(s),
      onError: () => { /* ignore */ }
    })

    scheduler.accept(pcmChunk(SAMPLE_RATE), SAMPLE_RATE)
    await scheduler.stop()

    expect(segments).toHaveLength(0)
  })

  it('serialises transcribe calls — never overlaps', async () => {
    const segments: LiveTranscriptSegment[] = []
    let inFlight = 0
    let maxInFlight = 0
    const transcribe = async () => {
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      await new Promise(r => setTimeout(r, 5))
      inFlight -= 1
      return 'ok'
    }
    const scheduler = new StreamingScheduler({
      windowSeconds: 0.1,
      buildWav: noopBuildWav,
      transcribe,
      onSegment: (s) => segments.push(s),
      onError: () => { /* ignore */ }
    })

    // Pump 5 windows worth of audio fast
    for (let i = 0; i < 5; i++) {
      scheduler.accept(pcmChunk(Math.round(SAMPLE_RATE * 0.1)), SAMPLE_RATE)
    }
    await scheduler.stop()

    expect(maxInFlight).toBe(1)
    expect(segments.length).toBeGreaterThanOrEqual(1)
  })

  it('reports monotonic, non-overlapping segment timestamps', async () => {
    const segments: LiveTranscriptSegment[] = []
    const scheduler = new StreamingScheduler({
      windowSeconds: 1,
      buildWav: noopBuildWav,
      transcribe: async () => 'ok',
      onSegment: (s) => segments.push(s),
      onError: () => { /* ignore */ }
    })

    scheduler.accept(pcmChunk(SAMPLE_RATE), SAMPLE_RATE)
    await waitMicrotasks()
    scheduler.accept(pcmChunk(SAMPLE_RATE), SAMPLE_RATE)
    await waitMicrotasks()
    scheduler.accept(pcmChunk(SAMPLE_RATE), SAMPLE_RATE)
    await scheduler.stop()

    expect(segments).toHaveLength(3)
    for (let i = 1; i < segments.length; i++) {
      expect(segments[i].startSec).toBeCloseTo(segments[i - 1].endSec, 5)
    }
  })

  it('merges accumulated audio when whisper is slower than real-time', async () => {
    // When two windows worth of audio arrive while one transcribe is still
    // in flight, the scheduler flushes them together as a single longer
    // segment rather than dropping audio. This is documented behaviour.
    const segments: LiveTranscriptSegment[] = []
    const transcribe = async () => {
      // Slow enough that subsequent accept() calls land while busy.
      await new Promise(r => setTimeout(r, 10))
      return 'ok'
    }
    const scheduler = new StreamingScheduler({
      windowSeconds: 1,
      buildWav: noopBuildWav,
      transcribe,
      onSegment: (s) => segments.push(s),
      onError: () => { /* ignore */ }
    })

    // Three full windows of audio fired without yielding — second and third
    // arrive while the first transcribe is still running.
    scheduler.accept(pcmChunk(SAMPLE_RATE), SAMPLE_RATE)
    scheduler.accept(pcmChunk(SAMPLE_RATE), SAMPLE_RATE)
    scheduler.accept(pcmChunk(SAMPLE_RATE), SAMPLE_RATE)
    await scheduler.stop()

    // First segment is the original 1s; second is the merged 2s leftover.
    expect(segments).toHaveLength(2)
    expect(segments[0].startSec).toBeCloseTo(0, 5)
    expect(segments[0].endSec).toBeCloseTo(1, 5)
    expect(segments[1].startSec).toBeCloseTo(1, 5)
    expect(segments[1].endSec).toBeCloseTo(3, 5)
  })

  it('keeps running after a transcribe error', async () => {
    const segments: LiveTranscriptSegment[] = []
    const errors: Error[] = []
    let call = 0
    const transcribe = async () => {
      call += 1
      if (call === 1) throw new Error('whisper boom')
      return 'recovered'
    }
    const scheduler = new StreamingScheduler({
      windowSeconds: 1,
      buildWav: noopBuildWav,
      transcribe,
      onSegment: (s) => segments.push(s),
      onError: (e) => errors.push(e)
    })

    scheduler.accept(pcmChunk(SAMPLE_RATE), SAMPLE_RATE)
    scheduler.accept(pcmChunk(SAMPLE_RATE), SAMPLE_RATE)
    await scheduler.stop()

    expect(errors).toHaveLength(1)
    expect(errors[0].message).toBe('whisper boom')
    expect(segments).toHaveLength(1)
    expect(segments[0].text).toBe('recovered')
  })
})
