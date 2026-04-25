import { describe, it, expect } from 'vitest'
import { applyAlignmentToSegments } from '../../src/main/transcription/forced-alignment'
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
