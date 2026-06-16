import type { FileTranscriptionRecord, FileTranscribeOutputFormat } from './types'

/** Format milliseconds as HH:MM:SS. Single source of truth (main + renderer). */
export function formatClock(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(totalSec / 3600)
  const m = Math.floor((totalSec % 3600) / 60)
  const s = totalSec % 60
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

/**
 * Plain-text transcript body, WYSIWYG to the on-screen view mode.
 * Returns trimmed text with no trailing newline (callers append one for file export).
 * Used by both 複製全文 (renderer) and .txt export (main).
 */
export function renderTranscriptText(
  record: FileTranscriptionRecord,
  mode: FileTranscribeOutputFormat
): string {
  if (mode === 'segment') {
    return record.segments.map(s => `[${formatClock(s.startMs)}] ${s.text}`).join('\n').trim()
  }
  if (mode === 'timestamped') {
    return record.paragraphs.map(p => `[${formatClock(p.startMs)}]\n${p.text}`).join('\n\n').trim()
  }
  // paragraph (純文字)
  return record.paragraphs.map(p => p.text).join('\n\n').trim()
}

/**
 * Markdown export: file header + meta always present; body follows the view mode.
 * In 'timestamped' mode this matches the previous .md output (backward compatible).
 */
export function renderTranscriptMarkdown(
  record: FileTranscriptionRecord,
  mode: FileTranscribeOutputFormat
): string {
  const header = `# ${record.sourceFileName}\n\n`
  const meta = `> ${formatClock(record.durationSeconds * 1000)}　·　${new Date(record.createdAt).toLocaleString('zh-TW')}\n\n`
  let body: string
  if (mode === 'segment') {
    body = record.segments.map(s => `**[${formatClock(s.startMs)}]** ${s.text}`).join('\n\n')
  } else if (mode === 'timestamped') {
    body = record.paragraphs.map(p => `**[${formatClock(p.startMs)}]**\n\n${p.text}`).join('\n\n')
  } else {
    body = record.paragraphs.map(p => p.text).join('\n\n')
  }
  return header + meta + body + '\n'
}
