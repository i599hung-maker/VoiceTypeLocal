import type { TranscriptSegment } from '../../shared/types'

/**
 * Known hallucination patterns that whisper.cpp produces when processing
 * silence, music, or very low-energy segments.  These are fragments of
 * YouTube subtitle metadata that leaked into the training data and get
 * "hallucinated" when the model has no real speech to transcribe.
 *
 * Each entry is a regex tested against the **full segment text** (trimmed).
 * A segment that matches ANY pattern is dropped entirely.
 *
 * Guidelines for adding patterns:
 *  - Only add phrases that NEVER appear in real spoken Mandarin/English.
 *  - Keep patterns anchored or narrow enough to avoid false positives.
 *  - Prefer full-segment matches (^ … $) when possible.
 */
const HALLUCINATION_PATTERNS: RegExp[] = [
  // --- Chinese YouTube subtitle residue ---
  /字幕志願者/,
  /字幕翻譯/,
  /字幕提供/,
  /字幕由/,
  /字幕組/,
  /字幕制作/,
  /字幕製作/,
  /請訂閱/,
  /感謝收看/,
  /謝謝觀看/,
  /謝謝收看/,
  /感謝觀看/,
  /歡迎訂閱/,
  /訂閱頻道/,
  /喜歡的話/,

  // --- Simplified Chinese variants (pre-OpenCC conversion) ---
  /请订阅/,
  /感谢收看/,
  /谢谢观看/,
  /谢谢收看/,
  /感谢观看/,
  /欢迎订阅/,
  /订阅频道/,
  /喜欢的话/,

  // --- Japanese subtitle residue ---
  /ご視聴ありがとうございました/,
  /チャンネル登録/,
  /字幕は.{0,10}が提供/,

  // --- Korean subtitle residue ---
  /자막 제공/,
  /구독과 좋아요/,
  /시청해 주셔서 감사합니다/,

  // --- English subtitle residue ---
  /subtitles?\s+by\b/i,
  /subtitles?\s+provided\b/i,
  /captioned\s+by\b/i,
  /^thanks?\s+for\s+watching[.!]?$/i,
  /^please\s+subscribe[.!]?$/i,
  /amara\.org/i,

  // --- Common volunteer / credit names that appear as full segments ---
  // 楊茜茜 is the most frequently reported one.
  /^楊茜茜$/,
  /^杨茜茜$/,

  // --- Repeated-token hallucinations (e.g. "的的的的的..." or "...") ---
  // A segment consisting of the same 1-2 char token repeated ≥5 times and
  // nothing else is almost certainly a decoding loop.
  /^(.{1,2})\1{4,}$/u,
]

/**
 * Test whether a single segment's text is a known hallucination.
 */
export function isHallucination(text: string): boolean {
  const trimmed = text.trim()
  if (trimmed.length === 0) return true // empty segments are always dropped
  return HALLUCINATION_PATTERNS.some(re => re.test(trimmed))
}

/**
 * Remove hallucinated segments from an array.
 * This is a pure function — it returns a new array without mutating the input.
 *
 * Intended to be called **after** chunk merging / dedup and **before**
 * paragraph grouping, so that hallucinated segments never pollute paragraphs.
 */
export function filterHallucinatedSegments(
  segments: TranscriptSegment[]
): TranscriptSegment[] {
  return segments.filter(seg => !isHallucination(seg.text))
}

/**
 * Prefix shared by all run-collapser placeholder texts. Producer
 * (collapseRepetitiveRuns) and consumer (LLM-correction guard in
 * file-transcription.ts) both reference this constant so they cannot
 * drift out of sync.
 */
export const REPETITIVE_RUN_PLACEHOLDER_PREFIX = '[Whisper 重複循環，跳過'

export interface CollapsedRun {
  startMs: number
  endMs: number
  runText: string
  segmentCount: number
  placeholderText: string
}

/**
 * Collapse consecutive runs of identical segment text into a single
 * placeholder segment. Catches whisper decoder loops that survive
 * Layer 2 (e.g. a loop confined to one chunk).
 *
 * Threshold is length-dependent so legitimate short repetitions
 * ("對對對") are preserved:
 *   - text.length >= 5: collapse runs of >= 3
 *   - text.length <= 4: collapse runs of >= 5
 *
 * Comparison is on text.trim() with exact match (no fuzzy matching).
 *
 * Returns both the collapsed segment array and metadata about each
 * collapsed run, so callers can log telemetry without re-scanning.
 */
export function collapseRepetitiveRuns(
  segments: TranscriptSegment[]
): { segments: TranscriptSegment[]; collapsedRuns: CollapsedRun[] } {
  const output: TranscriptSegment[] = []
  const collapsedRuns: CollapsedRun[] = []

  let i = 0
  while (i < segments.length) {
    const runStart = i
    const runText = segments[i].text.trim()
    while (
      i + 1 < segments.length &&
      segments[i + 1].text.trim() === runText
    ) {
      i++
    }
    const runLen = i - runStart + 1
    const threshold = runText.length >= 5 ? 3 : 5

    if (runLen >= threshold) {
      const first = segments[runStart]
      const last = segments[i]
      const durationS = Math.round((last.endMs - first.startMs) / 1000)
      const placeholderText = `${REPETITIVE_RUN_PLACEHOLDER_PREFIX} ${durationS}s × ${runLen} 段]`
      output.push({
        startMs: first.startMs,
        endMs: last.endMs,
        text: placeholderText,
      })
      collapsedRuns.push({
        startMs: first.startMs,
        endMs: last.endMs,
        runText,
        segmentCount: runLen,
        placeholderText,
      })
    } else {
      for (let k = runStart; k <= i; k++) {
        output.push(segments[k])
      }
    }
    i++
  }

  return { segments: output, collapsedRuns }
}
