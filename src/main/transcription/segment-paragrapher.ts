import type { TranscriptParagraph, TranscriptSegment } from '../../shared/types'

export interface ParagrapherOptions {
  /** Start a new paragraph when pause between segments exceeds this (ms). */
  longPauseMs: number
  /** Pause threshold when previous segment already ended with sentence punctuation. */
  shortPauseAfterPunctMs: number
  /** Force-split when a paragraph gets too long (in characters). */
  softCharLimit: number
  /** Never merge into a paragraph exceeding this (in characters). */
  hardCharLimit: number
}

export const DEFAULT_PARAGRAPHER_OPTIONS: ParagrapherOptions = {
  longPauseMs: 1500,
  shortPauseAfterPunctMs: 500,
  softCharLimit: 200,
  hardCharLimit: 400
}

const SENTENCE_END_PUNCT = /[。！？!?.…]["'」』)）]*\s*$/u

function endsWithSentencePunct(text: string): boolean {
  return SENTENCE_END_PUNCT.test(text.trim())
}

/**
 * Group Whisper segments into human-readable paragraphs using pause & punctuation heuristics.
 * Pure function — deterministic over inputs, unit-testable without fixtures.
 */
export function groupIntoParagraphs(
  segments: TranscriptSegment[],
  opts: Partial<ParagrapherOptions> = {}
): TranscriptParagraph[] {
  const options = { ...DEFAULT_PARAGRAPHER_OPTIONS, ...opts }
  const paragraphs: TranscriptParagraph[] = []
  if (segments.length === 0) return paragraphs

  let currentStart = segments[0].startMs
  let currentEnd = segments[0].endMs
  let currentText = segments[0].text.trim()

  const flush = (): void => {
    if (currentText.length === 0) return
    paragraphs.push({
      startMs: currentStart,
      endMs: currentEnd,
      text: currentText
    })
  }

  for (let i = 1; i < segments.length; i++) {
    const prev = segments[i - 1]
    const curr = segments[i]
    const gap = Math.max(0, curr.startMs - prev.endMs)
    const prevEndsSentence = endsWithSentencePunct(prev.text)

    const wouldLongPause = gap >= options.longPauseMs
    const wouldSentenceBreak = prevEndsSentence && gap >= options.shortPauseAfterPunctMs
    const wouldSoftLimit = prevEndsSentence && currentText.length >= options.softCharLimit
    const wouldHardLimit = currentText.length >= options.hardCharLimit

    if (wouldLongPause || wouldSentenceBreak || wouldSoftLimit || wouldHardLimit) {
      flush()
      currentStart = curr.startMs
      currentEnd = curr.endMs
      currentText = curr.text.trim()
      continue
    }

    currentText = joinSegmentText(currentText, curr.text.trim())
    currentEnd = curr.endMs
  }

  flush()
  return paragraphs
}

/**
 * For CJK, join segments directly (no space). For latin text, ensure a single space.
 */
function joinSegmentText(left: string, right: string): string {
  if (!left) return right
  if (!right) return left
  const leftLast = left[left.length - 1]
  const rightFirst = right[0]
  const leftIsCJK = /[一-鿿㐀-䶿]/.test(leftLast)
  const rightIsCJK = /[一-鿿㐀-䶿]/.test(rightFirst)
  if (leftIsCJK || rightIsCJK) {
    return left + right
  }
  return `${left} ${right}`
}
