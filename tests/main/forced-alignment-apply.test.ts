import { describe, it, expect } from 'vitest'
import {
  applyAlignmentToSegments,
  groupSegmentsForAlignment,
} from '../../src/main/transcription/forced-alignment'
import type { TranscriptSegment } from '../../src/shared/types'

describe('applyAlignmentToSegments', () => {
  it('re-times each segment using char timestamps', () => {
    const segments: TranscriptSegment[] = [
      { startMs: 0, endMs: 3000, text: '你好嗎' },     // 3 chars
      { startMs: 3000, endMs: 5000, text: '我很好' },   // 3 chars
    ]
    const charTimestamps = [
      { char: '你', startMs: 100, endMs: 250 },
      { char: '好', startMs: 250, endMs: 380 },
      { char: '嗎', startMs: 380, endMs: 500 },
      { char: '我', startMs: 1200, endMs: 1340 },
      { char: '很', startMs: 1340, endMs: 1480 },
      { char: '好', startMs: 1480, endMs: 1620 },
    ]
    const out = applyAlignmentToSegments(segments, charTimestamps)
    expect(out).toEqual([
      { startMs: 100, endMs: 500, text: '你好嗎' },
      { startMs: 1200, endMs: 1620, text: '我很好' },
    ])
  })

  it('throws if char count mismatches', () => {
    const segments: TranscriptSegment[] = [{ startMs: 0, endMs: 1000, text: 'hi' }]
    expect(() => applyAlignmentToSegments(segments, [
      { char: 'h', startMs: 0, endMs: 500 },
      // missing 'i'
    ])).toThrow(/char count/)
  })
})

describe('groupSegmentsForAlignment', () => {
  const seg = (startMs: number, endMs: number, text: string): TranscriptSegment => ({ startMs, endMs, text })

  it('returns empty for empty input', () => {
    expect(groupSegmentsForAlignment([], 30_000)).toEqual([])
  })

  it('keeps everything in one window when total span ≤ limit', () => {
    const segments = [seg(0, 5000, '一'), seg(5000, 10000, '二'), seg(10000, 15000, '三')]
    const windows = groupSegmentsForAlignment(segments, 30_000)
    expect(windows).toHaveLength(1)
    expect(windows[0]).toEqual({ kind: 'align', startMs: 0, endMs: 15000, segments })
  })

  it('splits when adding next segment would exceed the limit', () => {
    const segments = [
      seg(0, 10000, '甲'),       // 10s
      seg(10000, 20000, '乙'),   // 20s cumulative
      seg(20000, 35000, '丙'),   // 35s cumulative — would exceed 30s, flush
      seg(35000, 40000, '丁'),
    ]
    const windows = groupSegmentsForAlignment(segments, 30_000)
    expect(windows).toHaveLength(2)
    expect(windows[0].segments.map(s => s.text).join('')).toBe('甲乙')
    expect(windows[0].endMs).toBe(20000)
    expect(windows[1].segments.map(s => s.text).join('')).toBe('丙丁')
    expect(windows[1].startMs).toBe(20000)
    expect(windows[1].endMs).toBe(40000)
  })

  it('puts an over-limit single segment alone in its own window', () => {
    const segments = [
      seg(0, 5000, '短'),
      seg(5000, 50000, '一段非常長的話'),  // 45s, alone exceeds limit
      seg(50000, 55000, '尾'),
    ]
    const windows = groupSegmentsForAlignment(segments, 30_000)
    // After flushing '短', the long segment becomes the window's first seg
    // and is alone (next seg would push past 30s from its own start).
    expect(windows).toHaveLength(3)
    expect(windows[0].segments.map(s => s.text).join('')).toBe('短')
    expect(windows[1].segments.map(s => s.text).join('')).toBe('一段非常長的話')
    expect(windows[2].segments.map(s => s.text).join('')).toBe('尾')
  })
})
