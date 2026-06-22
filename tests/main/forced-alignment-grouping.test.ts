import { describe, it, expect } from 'vitest'
import { groupSegmentsForAlignment } from '../../src/main/transcription/forced-alignment'
import type { TranscriptSegment } from '../../src/shared/types'

const seg = (startMs: number, endMs: number, text = 'x'): TranscriptSegment =>
  ({ startMs, endMs, text })

describe('groupSegmentsForAlignment', () => {
  it('returns empty array for empty input', () => {
    expect(groupSegmentsForAlignment([], 30_000)).toEqual([])
  })

  it('groups multiple small segments into a single align window', () => {
    const segs = [seg(0, 1000), seg(1000, 2500), seg(2500, 4000)]
    const windows = groupSegmentsForAlignment(segs, 30_000)
    expect(windows).toHaveLength(1)
    expect(windows[0]).toEqual({
      kind: 'align',
      startMs: 0,
      endMs: 4000,
      segments: segs,
    })
  })

  it('splits across multiple align windows at the cap boundary', () => {
    // Cap = 10s. Segs = [0-4s, 4-8s, 8-12s, 12-16s].
    // Adding segs[2] (ends at 12000ms) to window starting at 0 would make
    // span = 12000 > 10000, so close window after segs[0..1] and start new.
    const segs = [seg(0, 4000), seg(4000, 8000), seg(8000, 12000), seg(12000, 16000)]
    const windows = groupSegmentsForAlignment(segs, 10_000)
    expect(windows).toHaveLength(2)
    expect(windows[0]).toMatchObject({ kind: 'align', startMs: 0, endMs: 8000 })
    expect(windows[0].segments).toHaveLength(2)
    expect(windows[1]).toMatchObject({ kind: 'align', startMs: 8000, endMs: 16000 })
    expect(windows[1].segments).toHaveLength(2)
  })

  it('emits a kind:skip window when a single segment exceeds maxWindowMs', () => {
    // Single 131s segment with cap 30s → must be a skip window.
    const huge = seg(0, 131_000, '準備進入臺鐵喵務處')
    const windows = groupSegmentsForAlignment([huge], 30_000)
    expect(windows).toHaveLength(1)
    expect(windows[0]).toEqual({ kind: 'skip', segments: [huge] })
  })

  it('places a skip window between two align windows', () => {
    const before = seg(0, 5_000)
    const huge = seg(5_000, 60_000)         // 55s span > 30s cap
    const after = seg(60_000, 64_000)
    const windows = groupSegmentsForAlignment([before, huge, after], 30_000)
    expect(windows).toHaveLength(3)
    expect(windows[0]).toMatchObject({ kind: 'align', startMs: 0, endMs: 5_000 })
    expect(windows[0].segments).toEqual([before])
    expect(windows[1]).toEqual({ kind: 'skip', segments: [huge] })
    expect(windows[2]).toMatchObject({ kind: 'align', startMs: 60_000, endMs: 64_000 })
    expect(windows[2].segments).toEqual([after])
  })

  it('emits skip windows back-to-back when consecutive segments are oversized', () => {
    const a = seg(0, 50_000)
    const b = seg(50_000, 100_000)
    const windows = groupSegmentsForAlignment([a, b], 30_000)
    expect(windows).toHaveLength(2)
    expect(windows[0]).toEqual({ kind: 'skip', segments: [a] })
    expect(windows[1]).toEqual({ kind: 'skip', segments: [b] })
  })
})
