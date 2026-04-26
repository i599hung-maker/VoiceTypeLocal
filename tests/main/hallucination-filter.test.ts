import { describe, expect, it } from 'vitest'
import {
  isHallucination,
  filterHallucinatedSegments,
  collapseRepetitiveRuns,
  REPETITIVE_RUN_PLACEHOLDER_PREFIX,
} from '../../src/main/transcription/hallucination-filter'
import type { TranscriptSegment } from '../../src/shared/types'

const seg = (startMs: number, endMs: number, text: string): TranscriptSegment => ({ startMs, endMs, text })

describe('isHallucination', () => {
  it('returns true for empty / whitespace-only text', () => {
    expect(isHallucination('')).toBe(true)
    expect(isHallucination('   ')).toBe(true)
  })

  // --- Chinese YouTube residue ---
  it.each([
    '字幕志願者',
    '由字幕志願者提供',
    '字幕翻譯：某某',
    '字幕提供',
    '字幕由Amara.org社區提供',
    '請訂閱我們的頻道',
    '感謝收看',
    '謝謝觀看',
    '謝謝收看',
    '感謝觀看',
    '歡迎訂閱',
    '訂閱頻道',
    '喜歡的話請點讚',
  ])('detects Chinese hallucination: "%s"', (text) => {
    expect(isHallucination(text)).toBe(true)
  })

  // --- Simplified Chinese variants ---
  it.each([
    '请订阅',
    '感谢收看',
    '谢谢观看',
    '谢谢收看',
    '感谢观看',
    '欢迎订阅',
    '订阅频道',
    '喜欢的话请点赞',
  ])('detects simplified Chinese hallucination: "%s"', (text) => {
    expect(isHallucination(text)).toBe(true)
  })

  // --- Japanese ---
  it.each([
    'ご視聴ありがとうございました',
    'チャンネル登録お願いします',
  ])('detects Japanese hallucination: "%s"', (text) => {
    expect(isHallucination(text)).toBe(true)
  })

  // --- Korean ---
  it.each([
    '자막 제공',
    '구독과 좋아요 부탁드립니다',
    '시청해 주셔서 감사합니다',
  ])('detects Korean hallucination: "%s"', (text) => {
    expect(isHallucination(text)).toBe(true)
  })

  // --- English ---
  it.each([
    'Subtitles by the Amara.org community',
    'subtitles provided by volunteers',
    'Captioned by XYZ',
    'Thanks for watching!',
    'Please subscribe!',
    'amara.org',
  ])('detects English hallucination: "%s"', (text) => {
    expect(isHallucination(text)).toBe(true)
  })

  // --- Volunteer name ---
  it('detects 楊茜茜 (frequent hallucination name)', () => {
    expect(isHallucination('楊茜茜')).toBe(true)
    expect(isHallucination('杨茜茜')).toBe(true)
  })

  // --- Repeated token loops ---
  it.each([
    '的的的的的的',
    '啊啊啊啊啊啊啊',
    '嗯嗯嗯嗯嗯嗯',
    '............',
    '......',
  ])('detects repeated-token loop: "%s"', (text) => {
    expect(isHallucination(text)).toBe(true)
  })

  // --- Real speech should NOT be filtered ---
  it.each([
    '今天我們要討論機器學習的基本概念',
    '到飯店之後我們先辦理入住手續',
    '這個字幕是自動產生的',  // contains 字幕 but not a hallucination pattern
    'Hello, welcome to this presentation',
    'The subscription model is different',
    '我訂了一間雙人房',  // contains 訂 but not 訂閱
    '楊茜茜今天來到了現場', // name embedded in real sentence, not full-segment match
  ])('preserves real speech: "%s"', (text) => {
    expect(isHallucination(text)).toBe(false)
  })
})

describe('filterHallucinatedSegments', () => {
  it('returns empty array for empty input', () => {
    expect(filterHallucinatedSegments([])).toEqual([])
  })

  it('passes through segments with real speech', () => {
    const input = [
      seg(0, 1000, '今天天氣很好'),
      seg(1000, 2000, '我們去散步吧'),
    ]
    const result = filterHallucinatedSegments(input)
    expect(result).toHaveLength(2)
    expect(result).toEqual(input)
  })

  it('removes hallucinated segments while preserving real ones', () => {
    const input = [
      seg(0, 1000, '今天天氣很好'),
      seg(1000, 2000, '字幕志願者'),
      seg(2000, 3000, '我們去散步吧'),
      seg(3000, 4000, '謝謝觀看'),
      seg(4000, 5000, '明天見'),
    ]
    const result = filterHallucinatedSegments(input)
    expect(result).toHaveLength(3)
    expect(result.map(s => s.text)).toEqual([
      '今天天氣很好',
      '我們去散步吧',
      '明天見',
    ])
  })

  it('removes all segments if all are hallucinations', () => {
    const input = [
      seg(0, 1000, '字幕翻譯'),
      seg(1000, 2000, '謝謝觀看'),
      seg(2000, 3000, ''),
    ]
    const result = filterHallucinatedSegments(input)
    expect(result).toHaveLength(0)
  })

  it('does not mutate the original array', () => {
    const input = [
      seg(0, 1000, '字幕志願者'),
      seg(1000, 2000, '真實內容'),
    ]
    const copy = [...input]
    filterHallucinatedSegments(input)
    expect(input).toEqual(copy)
  })

  it('preserves segment order and timing', () => {
    const input = [
      seg(100, 500, '的的的的的的'),  // hallucination
      seg(1000, 2000, '第一段'),
      seg(2500, 3500, 'ご視聴ありがとうございました'),  // hallucination
      seg(4000, 5000, '第二段'),
    ]
    const result = filterHallucinatedSegments(input)
    expect(result).toEqual([
      seg(1000, 2000, '第一段'),
      seg(4000, 5000, '第二段'),
    ])
  })
})

describe('collapseRepetitiveRuns', () => {
  it('returns empty array for empty input', () => {
    expect(collapseRepetitiveRuns([]).segments).toEqual([])
    expect(collapseRepetitiveRuns([]).collapsedRuns).toEqual([])
  })

  it('passes single segment through unchanged', () => {
    const input = [seg(0, 1000, '在這裡面上的設計')]
    const out = collapseRepetitiveRuns(input)
    expect(out.segments).toEqual(input)
    expect(out.collapsedRuns).toEqual([])
  })

  it('collapses 30 consecutive identical long-text segments (the user real case)', () => {
    const input = Array.from({ length: 30 }, (_, i) =>
      seg(i * 1000, i * 1000 + 1000, '在這裡面上的設計')
    )
    const out = collapseRepetitiveRuns(input)
    expect(out.segments).toHaveLength(1)
    expect(out.segments[0].startMs).toBe(0)
    expect(out.segments[0].endMs).toBe(30_000)
    expect(out.segments[0].text.startsWith(REPETITIVE_RUN_PLACEHOLDER_PREFIX)).toBe(true)
    expect(out.segments[0].text).toContain('30 段')
    expect(out.segments[0].text).toContain('30s')
    expect(out.collapsedRuns).toHaveLength(1)
    expect(out.collapsedRuns[0].segmentCount).toBe(30)
    expect(out.collapsedRuns[0].runText).toBe('在這裡面上的設計')
  })

  it('collapses long text (>=5 chars) at threshold of 3', () => {
    const input = [
      seg(0, 1000, '在這裡面上的設計'),
      seg(1000, 2000, '在這裡面上的設計'),
      seg(2000, 3000, '在這裡面上的設計'),
    ]
    const out = collapseRepetitiveRuns(input)
    expect(out.segments).toHaveLength(1)
    expect(out.collapsedRuns[0].segmentCount).toBe(3)
  })

  it('preserves long text repeated only 2 times (below threshold)', () => {
    const input = [
      seg(0, 1000, '在這裡面上的設計'),
      seg(1000, 2000, '在這裡面上的設計'),
    ]
    const out = collapseRepetitiveRuns(input)
    expect(out.segments).toEqual(input)
    expect(out.collapsedRuns).toEqual([])
  })

  it('collapses short text (<=4 chars) at threshold of 5', () => {
    const input = Array.from({ length: 5 }, (_, i) =>
      seg(i * 1000, i * 1000 + 1000, '對對對')
    )
    const out = collapseRepetitiveRuns(input)
    expect(out.segments).toHaveLength(1)
    expect(out.collapsedRuns[0].segmentCount).toBe(5)
  })

  it('preserves short text repeated only 4 times (below threshold)', () => {
    const input = Array.from({ length: 4 }, (_, i) =>
      seg(i * 1000, i * 1000 + 1000, '對對對')
    )
    const out = collapseRepetitiveRuns(input)
    expect(out.segments).toEqual(input)
    expect(out.collapsedRuns).toEqual([])
  })

  it('collapses two separate runs split by a different segment', () => {
    const input = [
      seg(0, 1000, '在這裡面上的設計'),
      seg(1000, 2000, '在這裡面上的設計'),
      seg(2000, 3000, '在這裡面上的設計'),
      seg(3000, 4000, '不一樣的句子'),
      seg(4000, 5000, '在這裡面上的設計'),
      seg(5000, 6000, '在這裡面上的設計'),
      seg(6000, 7000, '在這裡面上的設計'),
    ]
    const out = collapseRepetitiveRuns(input)
    expect(out.segments).toHaveLength(3)
    expect(out.segments[0].text.startsWith(REPETITIVE_RUN_PLACEHOLDER_PREFIX)).toBe(true)
    expect(out.segments[1].text).toBe('不一樣的句子')
    expect(out.segments[2].text.startsWith(REPETITIVE_RUN_PLACEHOLDER_PREFIX)).toBe(true)
    expect(out.collapsedRuns).toHaveLength(2)
  })

  it('placeholder timestamps span first.startMs to last.endMs of the run', () => {
    const input = [
      seg(5000, 6000, '在這裡面上的設計'),
      seg(6000, 7000, '在這裡面上的設計'),
      seg(7000, 8500, '在這裡面上的設計'),
    ]
    const out = collapseRepetitiveRuns(input)
    expect(out.segments[0].startMs).toBe(5000)
    expect(out.segments[0].endMs).toBe(8500)
  })

  it('treats trim-equal text as same (whitespace-insensitive)', () => {
    const input = [
      seg(0, 1000, '在這裡面上的設計'),
      seg(1000, 2000, '  在這裡面上的設計  '),
      seg(2000, 3000, '在這裡面上的設計\n'),
    ]
    const out = collapseRepetitiveRuns(input)
    expect(out.segments).toHaveLength(1)
    expect(out.collapsedRuns[0].segmentCount).toBe(3)
  })

  it('preserves real unique segments around a collapsed run', () => {
    const input = [
      seg(0, 1000, '今天天氣很好'),
      seg(1000, 2000, '我們去散步吧'),
      ...Array.from({ length: 10 }, (_, i) =>
        seg(2000 + i * 1000, 2000 + i * 1000 + 1000, '在這裡面上的設計')
      ),
      seg(12000, 13000, '結束'),
    ]
    const out = collapseRepetitiveRuns(input)
    expect(out.segments).toHaveLength(4)
    expect(out.segments[0].text).toBe('今天天氣很好')
    expect(out.segments[1].text).toBe('我們去散步吧')
    expect(out.segments[2].text.startsWith(REPETITIVE_RUN_PLACEHOLDER_PREFIX)).toBe(true)
    expect(out.segments[3].text).toBe('結束')
  })

  it('does not mutate the input array', () => {
    const input = Array.from({ length: 5 }, (_, i) =>
      seg(i * 1000, i * 1000 + 1000, '在這裡面上的設計')
    )
    const copy = [...input]
    collapseRepetitiveRuns(input)
    expect(input).toEqual(copy)
  })

  it('uses long-text threshold (3) for exactly 5-char text (boundary check)', () => {
    // Length-5 text: 'ABCDE' (5 chars). Should use threshold 3, so 3 repeats collapses.
    const input = Array.from({ length: 3 }, (_, i) =>
      seg(i * 1000, i * 1000 + 1000, 'ABCDE')
    )
    const out = collapseRepetitiveRuns(input)
    expect(out.segments).toHaveLength(1)
    expect(out.collapsedRuns[0].segmentCount).toBe(3)
  })

  it('uses short-text threshold (5) for exactly 4-char text (boundary check)', () => {
    // Length-4 text: 'ABCD'. Should use threshold 5, so 4 repeats does NOT collapse.
    const input = Array.from({ length: 4 }, (_, i) =>
      seg(i * 1000, i * 1000 + 1000, 'ABCD')
    )
    const out = collapseRepetitiveRuns(input)
    expect(out.segments).toEqual(input)
    expect(out.collapsedRuns).toEqual([])
  })
})
