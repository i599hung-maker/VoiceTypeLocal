import { describe, expect, it } from 'vitest'
import { planChunks, mergeWithDedup } from '../../src/main/transcription/file-transcription'
import type { TranscriptSegment } from '../../src/shared/types'

describe('planChunks', () => {
  it('returns empty for zero duration', () => {
    expect(planChunks(0, 300, 2)).toEqual([])
  })

  it('returns a single chunk when duration <= chunk size', () => {
    expect(planChunks(120, 300, 2)).toEqual([{ startSec: 0, endSec: 120 }])
    expect(planChunks(300, 300, 2)).toEqual([{ startSec: 0, endSec: 300 }])
  })

  it('walks chunks with overlap until end of audio', () => {
    const chunks = planChunks(900, 300, 2)
    // step = 298
    expect(chunks).toEqual([
      { startSec: 0, endSec: 300 },
      { startSec: 298, endSec: 598 },
      { startSec: 596, endSec: 896 },
      { startSec: 894, endSec: 900 }
    ])
  })

  it('trailing chunk never exceeds total duration', () => {
    const chunks = planChunks(305, 300, 2)
    expect(chunks[chunks.length - 1].endSec).toBe(305)
  })
})

describe('mergeWithDedup', () => {
  const seg = (s: number, e: number, t = ''): TranscriptSegment => ({ startMs: s, endMs: e, text: t })

  it('returns a copy of incoming when existing is empty', () => {
    const incoming = [seg(0, 500)]
    expect(mergeWithDedup([], incoming)).toEqual(incoming)
  })

  it('drops incoming segments that start before existing end (minus slack)', () => {
    const existing = [seg(0, 1000), seg(1000, 2000)]
    // second chunk overlaps: first two segments start before 2000 - 250 = 1750.
    const incoming = [seg(1500, 2100, 'dup'), seg(2200, 3000, 'new')]
    const out = mergeWithDedup(existing, incoming)
    expect(out).toHaveLength(3)
    expect(out[2].text).toBe('new')
  })

  it('keeps segments within slack window', () => {
    const existing = [seg(0, 2000)]
    const incoming = [seg(1800, 2200)] // starts > 2000 - 250
    const out = mergeWithDedup(existing, incoming)
    expect(out).toHaveLength(2)
  })
})
