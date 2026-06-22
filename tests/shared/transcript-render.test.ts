import { describe, expect, it } from 'vitest'
import {
  formatClock,
  renderTranscriptText,
  renderTranscriptMarkdown
} from '../../src/shared/transcript-render'
import type { FileTranscriptionRecord } from '../../src/shared/types'

function makeRecord(overrides: Partial<FileTranscriptionRecord> = {}): FileTranscriptionRecord {
  return {
    id: 'r1',
    sourceFileName: 'lesson.mp4',
    sourceFileSizeBytes: 1000,
    durationSeconds: 95,
    rawText: '',
    segments: [
      { startMs: 7000, endMs: 12000, text: '哈囉，各位同學。' },
      { startMs: 15000, endMs: 20000, text: '我是 Harry。' }
    ],
    paragraphs: [
      { startMs: 7000, endMs: 80000, text: '哈囉，各位同學，我是 Harry。' },
      { startMs: 90000, endMs: 95000, text: '越買越多的賣場形態。' }
    ],
    outputFormat: 'timestamped',
    whisperModel: 'large-v3',
    llmCorrected: false,
    llmModel: null,
    audioFileName: null,
    createdAt: '2026-06-16T00:00:00.000Z',
    timing: { decodeMs: 0, enhanceMs: null, asrMs: 0, llmMs: null, totalMs: 0 },
    ...overrides
  }
}

describe('formatClock', () => {
  it('formats ms as HH:MM:SS', () => {
    expect(formatClock(7000)).toBe('00:00:07')
    expect(formatClock(90000)).toBe('00:01:30')
    expect(formatClock(3661000)).toBe('01:01:01')
  })
  it('clamps negatives to zero', () => {
    expect(formatClock(-500)).toBe('00:00:00')
  })
})

describe('renderTranscriptText', () => {
  it('segment: timestamp inline, one line per segment', () => {
    expect(renderTranscriptText(makeRecord(), 'segment')).toBe(
      '[00:00:07] 哈囉，各位同學。\n[00:00:15] 我是 Harry。'
    )
  })
  it('timestamped: timestamp on its own line + paragraph, blank line between', () => {
    expect(renderTranscriptText(makeRecord(), 'timestamped')).toBe(
      '[00:00:07]\n哈囉，各位同學，我是 Harry。\n\n[00:01:30]\n越買越多的賣場形態。'
    )
  })
  it('paragraph: plain paragraphs, no timestamps', () => {
    expect(renderTranscriptText(makeRecord(), 'paragraph')).toBe(
      '哈囉，各位同學，我是 Harry。\n\n越買越多的賣場形態。'
    )
  })
  it('empty record renders empty string', () => {
    const empty = makeRecord({ segments: [], paragraphs: [] })
    expect(renderTranscriptText(empty, 'segment')).toBe('')
    expect(renderTranscriptText(empty, 'timestamped')).toBe('')
    expect(renderTranscriptText(empty, 'paragraph')).toBe('')
  })
})

describe('renderTranscriptMarkdown', () => {
  it('always starts with the file header', () => {
    expect(renderTranscriptMarkdown(makeRecord(), 'timestamped')).toMatch(/^# lesson\.mp4\n\n/)
  })
  it('timestamped: bold timestamp + paragraph (current .md behavior)', () => {
    const md = renderTranscriptMarkdown(makeRecord(), 'timestamped')
    expect(md).toContain('**[00:00:07]**\n\n哈囉，各位同學，我是 Harry。')
    expect(md).toContain('**[00:01:30]**\n\n越買越多的賣場形態。')
  })
  it('segment: bold timestamp inline per segment', () => {
    const md = renderTranscriptMarkdown(makeRecord(), 'segment')
    expect(md).toContain('**[00:00:07]** 哈囉，各位同學。')
    expect(md).toContain('**[00:00:15]** 我是 Harry。')
  })
  it('paragraph: no timestamps in body but header still present', () => {
    const md = renderTranscriptMarkdown(makeRecord(), 'paragraph')
    expect(md).toMatch(/^# lesson\.mp4\n\n/)
    expect(md).not.toContain('[00:00:07]')
    expect(md).toContain('哈囉，各位同學，我是 Harry。')
  })
  it('ends with a trailing newline', () => {
    expect(renderTranscriptMarkdown(makeRecord(), 'paragraph').endsWith('\n')).toBe(true)
  })
})
