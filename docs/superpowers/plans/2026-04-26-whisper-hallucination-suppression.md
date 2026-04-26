# Whisper Cross-Segment Hallucination Suppression Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Reduce Whisper cross-segment repetitive hallucinations (decoder loops on noisy/echo audio) via three independent defense layers.

**Architecture:** Defense in depth — (1) flip `enhanceAudio` default ON to improve input quality, (2) add whisper.cpp `--no-context` flag to break cross-segment loop propagation, (3) add a length-aware run-collapser in post-processing that replaces consecutive identical segments with a single placeholder. Each layer is independently effective and observable.

**Tech Stack:** TypeScript, Electron (main + renderer), whisper.cpp (vendored), DeepFilterNet (audio enhancement), vitest (tests).

**Spec:** [docs/superpowers/specs/2026-04-26-whisper-hallucination-suppression-design.md](../specs/2026-04-26-whisper-hallucination-suppression-design.md)

---

## File Structure

| File | Purpose | Change |
|------|---------|--------|
| `src/main/transcription/hallucination-filter.ts` | Hallucination detection + run collapsing | Modify: add constant + new exported function |
| `tests/main/hallucination-filter.test.ts` | Unit tests for above | Modify: add new `describe` block |
| `src/main/transcription/file-transcription.ts` | Pipeline orchestration | Modify: wire collapser into pipeline + LLM guard |
| `src/main/transcription/whisper.ts` | whisper.cpp CLI invocation | Modify: add `-nc -tpi -et` flags + comment update |
| `src/renderer/components/FileTranscribe.tsx` | Renderer UI | Modify: flip `enhanceAudio` default + update help text |

---

## Task 1: Layer 3 — `collapseRepetitiveRuns` (TDD)

**Files:**
- Modify: `src/main/transcription/hallucination-filter.ts` (add export at end)
- Modify: `tests/main/hallucination-filter.test.ts` (add new `describe` block at end)

- [ ] **Step 1: Write failing tests for the new function**

Append to `tests/main/hallucination-filter.test.ts` (after the existing `describe('filterHallucinatedSegments', ...)` block, before the file's last line):

```ts
import {
  collapseRepetitiveRuns,
  REPETITIVE_RUN_PLACEHOLDER_PREFIX,
} from '../../src/main/transcription/hallucination-filter'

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
})
```

- [ ] **Step 2: Run tests, expect compile failure**

Run: `npm test -- tests/main/hallucination-filter.test.ts`
Expected: TypeScript compile error — `collapseRepetitiveRuns` and `REPETITIVE_RUN_PLACEHOLDER_PREFIX` not exported.

- [ ] **Step 3: Implement the constant and function**

Append to `src/main/transcription/hallucination-filter.ts`:

```ts
/**
 * Prefix shared by all run-collapser placeholder texts. Producer
 * (collapseRepetitiveRuns) and consumer (LLM-correction guard in
 * file-transcription.ts) both reference this constant so they cannot
 * drift out of sync.
 */
export const REPETITIVE_RUN_PLACEHOLDER_PREFIX = '[Whisper 重複循環，跳過'

interface CollapsedRun {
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
```

- [ ] **Step 4: Run tests, expect all pass**

Run: `npm test -- tests/main/hallucination-filter.test.ts`
Expected: all `collapseRepetitiveRuns` tests pass; existing `isHallucination` and `filterHallucinatedSegments` tests still pass.

- [ ] **Step 5: Commit**

```bash
git add src/main/transcription/hallucination-filter.ts tests/main/hallucination-filter.test.ts
git commit -m "feat(hallucination): add collapseRepetitiveRuns for cross-segment loops

Detects consecutive runs of identical segment text and replaces them
with a single placeholder segment. Length-dependent threshold preserves
short legitimate repetition (對對對) while catching long-phrase loops
(>= 5 chars, run >= 3) and short-token loops (<= 4 chars, run >= 5).

Returns collapsedRuns metadata so callers can log telemetry without
re-scanning."
```

---

## Task 2: Wire collapser into pipeline + telemetry

**Files:**
- Modify: `src/main/transcription/file-transcription.ts:25` (import) and `:732-740` (insertion point)

- [ ] **Step 1: Update import**

In `src/main/transcription/file-transcription.ts`, locate line 25:

```ts
import { filterHallucinatedSegments } from './hallucination-filter'
```

Replace with:

```ts
import { collapseRepetitiveRuns, filterHallucinatedSegments } from './hallucination-filter'
```

- [ ] **Step 2: Insert collapser call after the existing log block**

Locate the existing block at lines 729-740:

```ts
    // 3) Filter hallucinated segments (YouTube-subtitle residue, repeated-token
    //    loops, etc.) that whisper produces during silence/music.
    const preFilterCount = segments.length
    segments = filterHallucinatedSegments(segments)
    if (segments.length < preFilterCount) {
      fileTranscribeLog('hallucination-filter', {
        jobId,
        before: preFilterCount,
        after: segments.length,
        removed: preFilterCount - segments.length
      })
    }
```

Replace with:

```ts
    // 3a) Filter hallucinated segments (YouTube-subtitle residue, repeated-token
    //     loops, etc.) that whisper produces during silence/music.
    const preFilterCount = segments.length
    segments = filterHallucinatedSegments(segments)
    if (segments.length < preFilterCount) {
      fileTranscribeLog('hallucination-filter', {
        jobId,
        before: preFilterCount,
        after: segments.length,
        removed: preFilterCount - segments.length
      })
    }

    // 3b) Collapse cross-segment decoder loops (Layer 3 safety net).
    //     Runs after single-segment filter so its drops don't break runs.
    const collapseResult = collapseRepetitiveRuns(segments)
    segments = collapseResult.segments
    if (collapseResult.collapsedRuns.length > 0) {
      fileTranscribeLog('repetitive-run-collapsed', {
        jobId,
        collapsedRuns: collapseResult.collapsedRuns,
      })
    }
```

- [ ] **Step 3: Type-check**

Run: `npx tsc --noEmit`
Expected: no errors related to file-transcription.ts.

- [ ] **Step 4: Run full test suite**

Run: `npm test`
Expected: all tests pass (no test changes here, but verify no regression).

- [ ] **Step 5: Commit**

```bash
git add src/main/transcription/file-transcription.ts
git commit -m "feat(transcription): wire collapseRepetitiveRuns into pipeline

Runs after the single-segment hallucination filter and before paragraph
grouping. Emits 'repetitive-run-collapsed' telemetry when any run is
collapsed, separate from the existing 'hallucination-filter' log."
```

---

## Task 3: LLM-correction guard for placeholder paragraphs

**Files:**
- Modify: `src/main/transcription/file-transcription.ts:748-767` (LLM correction loop)

- [ ] **Step 1: Update import to include marker constant**

Locate the import line modified in Task 2:

```ts
import { collapseRepetitiveRuns, filterHallucinatedSegments } from './hallucination-filter'
```

Replace with:

```ts
import {
  REPETITIVE_RUN_PLACEHOLDER_PREFIX,
  collapseRepetitiveRuns,
  filterHallucinatedSegments,
} from './hallucination-filter'
```

- [ ] **Step 2: Add guard inside the LLM-correction loop**

Locate the loop body around lines 754-766. Current code:

```ts
        for (let i = 0; i < paragraphs.length; i++) {
          if (signal.aborted) throw new DOMException('cancelled', 'AbortError')
          const p = paragraphs[i]
          const hasCJK = /[一-鿿㐀-䶿]/.test(p.text)
          const text = hasCJK
            ? await correctTranscriptionLocal(p.text, settings, dictionary)
            : p.text
          corrected.push({ ...p, text })
          emitStage('correcting', {
            progress: 0.9 + (0.08 * (i + 1)) / paragraphs.length,
            message: `LLM 修正中 (${i + 1} / ${paragraphs.length})`
          })
        }
```

Replace the body to skip placeholder-bearing paragraphs:

```ts
        for (let i = 0; i < paragraphs.length; i++) {
          if (signal.aborted) throw new DOMException('cancelled', 'AbortError')
          const p = paragraphs[i]
          const containsPlaceholder = p.text.includes(REPETITIVE_RUN_PLACEHOLDER_PREFIX)
          const hasCJK = /[一-鿿㐀-䶿]/.test(p.text)
          const text = (hasCJK && !containsPlaceholder)
            ? await correctTranscriptionLocal(p.text, settings, dictionary)
            : p.text
          corrected.push({ ...p, text })
          emitStage('correcting', {
            progress: 0.9 + (0.08 * (i + 1)) / paragraphs.length,
            message: `LLM 修正中 (${i + 1} / ${paragraphs.length})`
          })
        }
```

- [ ] **Step 3: Type-check**

Run: `npx tsc --noEmit`
Expected: no errors.

- [ ] **Step 4: Run tests**

Run: `npm test`
Expected: all tests pass.

- [ ] **Step 5: Commit**

```bash
git add src/main/transcription/file-transcription.ts
git commit -m "feat(transcription): skip LLM correction for placeholder paragraphs

LLM correction would 'fix' (delete) the [Whisper 重複循環…] placeholder.
Detect it via the shared REPETITIVE_RUN_PLACEHOLDER_PREFIX constant and
pass the paragraph through unchanged."
```

---

## Task 4: Layer 2 — whisper.cpp decoder flags

**Files:**
- Modify: `src/main/transcription/whisper.ts:282-307` (`buildMainCliArgs`)

- [ ] **Step 1: Verify flag names against vendored whisper-cli**

Run:

```bash
ls -la "$(find /Users/jared/VoiceTypeLocal -path '*/whisper-bin/whisper-cli*' -o -path '*/vendor/*/whisper-cli*' 2>/dev/null | head -1)" && \
"$(find /Users/jared/VoiceTypeLocal -path '*/whisper-bin/whisper-cli*' -o -path '*/vendor/*/whisper-cli*' 2>/dev/null | head -1)" -h 2>&1 | grep -E "(no-context|temperature-inc|entropy-thold|^\s+-(nc|tpi|et)\b)"
```

Expected: lines containing `-nc`, `-tpi`, `-et` and their long forms (`--no-context`, `--temperature-inc`, `--entropy-thold`).

If any flag is missing from the vendored binary, substitute the long form (or, if the long form is also absent, document the gap as a follow-up issue and skip that flag in Step 2).

- [ ] **Step 2: Update `buildMainCliArgs`**

Locate lines 282-307. Current code:

```ts
  private buildMainCliArgs(
    modelPath: string,
    wavPath: string,
    outStem: string,
    whisperComputeType: WhisperComputeType
  ): string[] {
    // -ml 40: cap each segment at ~40 chars so the output is suitable as
    //        video-editor subtitles (each subtitle ~1 line).
    // -sow : split on word boundaries rather than token boundaries so CJK /
    //        Latin punctuation-aware splits look natural.
    // -sns : suppress non-speech tokens — reduces phrase-substitution
    //        hallucinations (e.g. "明鏡與點點欄目", "字幕志願者") on
    //        low-confidence segments.
    // --vad: feed the silero VAD model so silence/music regions are
    //        skipped before they reach the decoder. Without this, Whisper
    //        repeatedly enters decoder loops on long silent stretches
    //        (the "我還想說" repetition / YouTube-subtitle phrase substitution).
    //        Historical caveat: whisper.cpp had a VAD timestamp-remap bug
    //        in older builds (segments after the first VAD region were
    //        reported in compressed time). If timestamp drift recurs,
    //        revisit this branch and consider gating VAD behind a setting.
    const args = [
      '-m', modelPath,
      '-f', wavPath,
      '-l', 'zh',
      '-ml', '40',
      '-sow',
      '-sns',
      '-oj',
      '-of', outStem
    ]
```

Replace the comment block and args array with:

```ts
  private buildMainCliArgs(
    modelPath: string,
    wavPath: string,
    outStem: string,
    whisperComputeType: WhisperComputeType
  ): string[] {
    // -ml 40: cap each segment at ~40 chars so the output is suitable as
    //        video-editor subtitles (each subtitle ~1 line).
    // -sow : split on word boundaries rather than token boundaries so CJK /
    //        Latin punctuation-aware splits look natural.
    // -sns : suppress non-speech tokens — reduces phrase-substitution
    //        hallucinations (e.g. "明鏡與點點欄目", "字幕志願者") on
    //        low-confidence segments.
    // -nc  : --no-context. Do NOT use the previous segment's transcribed
    //        text as initial prompt for the next segment. This breaks the
    //        dominant cross-segment decoder-loop propagation mechanism:
    //        without it, one bad segment ("在這裡面上的設計") gets fed to
    //        the next segment as a prompt, biasing it toward the same
    //        output, producing 30+ identical hallucinated segments on
    //        noisy/echo audio. Trade-off: lose LM-style coherence across
    //        segment boundaries (anaphora, topic continuation). Acceptable
    //        because output is verbatim transcription, paragraphs are
    //        timestamp-grouped, and per-paragraph LLM correction recovers
    //        most coherence downstream.
    // -tpi 0.2 / -et 2.4: explicit values matching whisper.cpp defaults
    //        for temperature-fallback (--temperature-inc) and entropy
    //        threshold (--entropy-thold). Made explicit so future
    //        whisper.cpp updates don't silently change in-engine fallback
    //        behavior — these enable a higher-temperature retry when the
    //        decoder produces low-entropy (repetitive) output.
    // --vad: feed the silero VAD model so silence/music regions are
    //        skipped before they reach the decoder. Without this, Whisper
    //        repeatedly enters decoder loops on long silent stretches
    //        (the "我還想說" repetition / YouTube-subtitle phrase substitution).
    //        Historical caveat: whisper.cpp had a VAD timestamp-remap bug
    //        in older builds (segments after the first VAD region were
    //        reported in compressed time). If timestamp drift recurs,
    //        revisit this branch and consider gating VAD behind a setting.
    const args = [
      '-m', modelPath,
      '-f', wavPath,
      '-l', 'zh',
      '-ml', '40',
      '-sow',
      '-sns',
      '-nc',
      '-tpi', '0.2',
      '-et', '2.4',
      '-oj',
      '-of', outStem
    ]
```

If Step 1 found that any flag uses long-form only, substitute (e.g. `'--no-context'` instead of `'-nc'`).

- [ ] **Step 3: Type-check**

Run: `npx tsc --noEmit`
Expected: no errors.

- [ ] **Step 4: Run tests**

Run: `npm test`
Expected: all tests pass (no whisper.ts unit tests exist, but verify no compile regression).

- [ ] **Step 5: Commit**

```bash
git add src/main/transcription/whisper.ts
git commit -m "feat(whisper): add --no-context + explicit fallback flags

-nc breaks the cross-segment decoder-loop propagation chain (the
dominant cause of 30+ identical hallucinated segments on noisy audio).
-tpi 0.2 and -et 2.4 pin the in-engine temperature-fallback behavior to
current whisper.cpp defaults so future updates don't silently change it."
```

---

## Task 5: Layer 1 — `enhanceAudio` default ON + UI copy

**Files:**
- Modify: `src/renderer/components/FileTranscribe.tsx:21` (default) and `:435-438` (UI copy)

- [ ] **Step 1: Flip the default**

Locate line 21:

```tsx
  const [enhanceAudio, setEnhanceAudio] = useState(false)
```

Replace with:

```tsx
  const [enhanceAudio, setEnhanceAudio] = useState(true)
```

- [ ] **Step 2: Update help text**

Locate lines 435-438:

```tsx
          <span className="text-sm font-medium text-slate-700">
            音訊增強（降噪 + 音量正規化）
            <span className="text-xs text-slate-500 ml-2">(實驗中；建議在手機/吵雜環境錄音時開啟)</span>
          </span>
```

Replace with:

```tsx
          <span className="text-sm font-medium text-slate-700">
            音訊增強（降噪 + 音量正規化）
            <span className="text-xs text-slate-500 ml-2">降低背景噪音與回音，建議多數情境啟用；乾淨錄音可關閉以加快處理速度</span>
          </span>
```

- [ ] **Step 3: Type-check**

Run: `npx tsc --noEmit`
Expected: no errors.

- [ ] **Step 4: Run tests**

Run: `npm test`
Expected: all tests pass.

- [ ] **Step 5: Commit**

```bash
git add src/renderer/components/FileTranscribe.tsx
git commit -m "feat(ui): default enhanceAudio ON + clarify help copy

The target use case (meetings, interviews, noisy real-world audio)
benefits from DeepFilterNet + loudnorm. Clean-audio users can toggle
off per-job."
```

---

## Task 6: Manual integration verification

**No file changes — this task is a verification gate.**

Use the user's real audio file containing the 06:00-06:42 hallucination passage (the one that produced 30+ "在這裡面上的設計" segments).

- [ ] **Step 1: Establish baseline (before Layer 2)**

Check out the parent commit of Task 4 (Layer 2 commit) so only Layer 3 collapser is active:

```bash
git log --oneline | head -10
```

Identify the commit hash for "feat(whisper): add --no-context…". Check out the commit immediately before it.

```bash
git checkout <hash-before-layer-2>
npm run dev
```

Drop the test audio in the FileTranscribe UI. Record the result:
- Number of segments before any filter (from `asr.done` log)
- Number of segments collapsed by `repetitive-run-collapsed`
- Final transcript content for the 06:00-06:42 region

Expected: ~30 hallucinated segments, all collapsed by Layer 3 into one placeholder.

- [ ] **Step 2: Verify Layer 2 effect**

```bash
git checkout <Task-4-commit>
npm run dev
```

Re-run the same audio. Record:
- Number of segments emitted by Whisper for the 06:00-06:42 region
- Whether `repetitive-run-collapsed` log fires at all

Expected: significantly fewer repetitions reach Layer 3 (target: ≤ 3-5 segments). If `repetitive-run-collapsed` does not fire, Layer 2 alone resolved the symptom — Layer 3 is now insurance only. If still ~30, `-nc` flag may not be applied to the binary actually invoked — investigate via stderr.

- [ ] **Step 3: Verify full stack (Layer 1+2+3)**

```bash
git checkout <Task-5-commit>
npm run dev
```

Re-run the same audio with `enhanceAudio` checkbox left at its new default (ON). Record:
- Whether the 06:00-06:42 region now has plausible transcribed text (Layer 1 may have rescued the audio)
- Or: whether it produces a single clean placeholder (Layers 2+3 caught the residual)

Either outcome is acceptable. The unacceptable outcome is "still ~30 hallucinated segments visible in final transcript."

- [ ] **Step 4: Return to branch tip**

```bash
git checkout feat/precise-timestamp-alignment
```

- [ ] **Step 5: Document findings (optional)**

If verification surfaces a deviation from spec expectations (Layer 2 didn't help / Layer 1 hurt clean audio / etc.), append a short "Verification notes" section to the spec doc and commit:

```bash
git add docs/superpowers/specs/2026-04-26-whisper-hallucination-suppression-design.md
git commit -m "docs(specs): hallucination suppression — verification notes"
```

If everything works as expected, no commit needed.

---

## Self-Review (completed)

**Spec coverage:**
- Layer 1 (default + UI) → Task 5
- Layer 2 (whisper flags) → Task 4
- Layer 3 algorithm → Task 1
- Layer 3 pipeline integration → Task 2
- Layer 3 LLM-correction guard → Task 3
- Telemetry (`repetitive-run-collapsed`) → Task 2
- Unit tests (11 spec cases) → Task 1 (all 11 + 1 mutation test = 12 cases)
- Manual integration verification → Task 6
- Shared marker constant → Task 1 (defines), Task 3 (consumes)

**Type consistency:**
- `collapseRepetitiveRuns` returns `{segments, collapsedRuns}` consistently across tasks
- `REPETITIVE_RUN_PLACEHOLDER_PREFIX` used identically in producer (Task 1) and consumer (Task 3)
- Placeholder text format `${PREFIX} ${durationS}s × ${runLen} 段]` matches the spec example exactly

**Placeholder scan:** None. Every step has either exact code or an exact command.
