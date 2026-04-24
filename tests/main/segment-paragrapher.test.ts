import { describe, expect, it } from 'vitest'
import { groupIntoParagraphs } from '../../src/main/transcription/segment-paragrapher'
import type { TranscriptSegment } from '../../src/shared/types'

const seg = (startMs: number, endMs: number, text: string): TranscriptSegment => ({ startMs, endMs, text })

describe('groupIntoParagraphs', () => {
  it('returns empty for empty input', () => {
    expect(groupIntoParagraphs([])).toEqual([])
  })

  it('merges close CJK segments into one paragraph', () => {
    const input = [
      seg(0, 1000, '今天要討論機器學習。'),
      seg(1100, 2000, '首先是監督式學習'),
      seg(2100, 3000, '接著是非監督式學習')
    ]
    const out = groupIntoParagraphs(input)
    expect(out).toHaveLength(1)
    expect(out[0].startMs).toBe(0)
    expect(out[0].endMs).toBe(3000)
    expect(out[0].text).toBe('今天要討論機器學習。首先是監督式學習接著是非監督式學習')
  })

  it('splits on long pause (>= longPauseMs)', () => {
    const input = [
      seg(0, 1000, 'hello world'),
      seg(5000, 6000, 'new topic')
    ]
    const out = groupIntoParagraphs(input)
    expect(out).toHaveLength(2)
    expect(out[0].text).toBe('hello world')
    expect(out[1].text).toBe('new topic')
  })

  it('splits after sentence-ending punctuation with short pause', () => {
    const input = [
      seg(0, 1000, '第一句話。'),
      seg(1600, 2500, '第二個段落的內容')
    ]
    const out = groupIntoParagraphs(input, { longPauseMs: 3000, shortPauseAfterPunctMs: 500 })
    expect(out).toHaveLength(2)
  })

  it('joins latin text with single space', () => {
    const input = [
      seg(0, 500, 'hello'),
      seg(600, 1000, 'world')
    ]
    const out = groupIntoParagraphs(input)
    expect(out[0].text).toBe('hello world')
  })

  it('respects hard character limit even without punctuation', () => {
    const long = 'a'.repeat(500)
    const input = [
      seg(0, 1000, long),
      seg(1100, 2000, 'next')
    ]
    const out = groupIntoParagraphs(input, { hardCharLimit: 300 })
    expect(out.length).toBeGreaterThanOrEqual(2)
  })
})
