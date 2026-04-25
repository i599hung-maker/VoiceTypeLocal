import { describe, expect, it } from 'vitest'
import {
  isHallucination,
  filterHallucinatedSegments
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
