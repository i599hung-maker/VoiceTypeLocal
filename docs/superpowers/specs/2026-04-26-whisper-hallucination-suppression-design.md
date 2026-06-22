# Whisper Cross-Segment Repetitive Hallucination Suppression — Design

**Date:** 2026-04-26
**Branch:** `feat/precise-timestamp-alignment` (combined with prior alignment work in a single PR)
**Status:** Approved, pending implementation plan

## Background

Whisper.cpp occasionally enters a decoder loop on noisy or echo-heavy audio that contains real speech. Observed in the wild: a ~42-second passage where one phrase ("在這裡面上的設計") was emitted as 30+ consecutive segments at ~1-second intervals, completely masking the actual spoken content. The user confirmed there was real, distinct speech in this passage — Whisper failed to transcribe it and got stuck in a self-reinforcing loop instead.

The existing single-segment hallucination filter ([hallucination-filter.ts](../../src/main/transcription/hallucination-filter.ts)) only catches:
- Known YouTube/subtitle residue phrases (regex match)
- Within-segment token repetition (e.g. `"的的的的的"`)

It does **not** detect cross-segment repetition. The chunk-overlap deduper (`mergeWithDedup` at [file-transcription.ts:901](../../src/main/transcription/file-transcription.ts#L901)) only filters by timestamp, not by text content.

### Root causes

1. **`condition_on_previous_text` is enabled by default in whisper.cpp.** Each segment's decoded text is fed to the next segment as initial prompt. Once one segment enters a loop, the loop text becomes the prompt for the next segment, actively propagating the failure. This is why a single decoder mishap turns into 30+ identical segments.
2. **Echo / reverb confuses the acoustic model.** Delayed copies of phonemes show up in the spectrogram and the model re-recognizes them as new instances of the same phoneme, reinforcing repetition decisions.
3. **Audio enhancement is opt-in.** `enhanceAudio` (DeepFilterNet denoise + ffmpeg loudnorm) defaults to OFF, so noisy input reaches the decoder unprocessed.

### Why a band-aid filter alone is insufficient

A pure post-hoc filter masks the symptom but loses real audio content. The user's case has actual speech in the affected window — replacing 30 hallucinated segments with a placeholder doesn't recover that speech, only stops the lie from propagating to downstream paragraph grouping and LLM correction. The right approach is **defense in depth**: reduce the rate at which loops occur (fix root causes), then catch the residual failures with a safety net.

## Goals

- Eliminate the dominant root-cause mechanism (cross-segment prompt propagation) so a single decoder mishap stays confined to one segment instead of cascading.
- Improve input quality by default so fewer mishaps occur in the first place.
- Add a safety net that detects the residual case and replaces it with a clearly-labelled placeholder, so downstream paragraph grouping and LLM correction are not poisoned by hallucinated text.
- Make each layer independently observable (logged) so the contribution of each can be measured.

## Non-goals

- Recovering the lost speech in the affected window. Once Whisper has failed on a passage, this spec does not attempt re-transcription with different parameters.
- Fuzzy / near-duplicate detection. The safety net uses exact-text comparison only.
- Density-window detection (e.g. "same text appears N times within 30s with interleaving"). Strict consecutive runs only.
- Auto-detection of noisy audio to selectively enable enhancement. `enhanceAudio` simply defaults to ON; user can disable via the existing checkbox.
- Migration of existing user preferences for `enhanceAudio`. The setting is component-local React state ([FileTranscribe.tsx:21](../../src/renderer/components/FileTranscribe.tsx#L21)), not persisted, so flipping the default is a one-line change with no migration surface.

## Architecture: defense in depth

```
Audio input
  │
  ├─ Layer 1: Preprocessing (improve input quality)
  │   └─ enhanceAudio (DeepFilterNet + loudnorm) — default ON
  │
  ├─ Layer 2: Decoder configuration (prevent cross-segment loop propagation)
  │   ├─ --max-context 0 (-mc 0)   — break the prompt-propagation chain
  │   │                              (functional equivalent of upstream
  │   │                              --no-context, which is absent from
  │   │                              the vendored whisper.cpp build —
  │   │                              see commit bc5f089)
  │   ├─ --temperature-inc 0.2     — explicit fallback temperature increment
  │   └─ --entropy-thold 2.4       — explicit decoder fallback threshold
  │
  └─ Layer 3: Post-processing safety net (catch residual loops)
      └─ collapseRepetitiveRuns() → placeholder segment
```

Each layer is independently effective and independently observable. Layer 1+2 reduce the probability of the failure occurring; Layer 3 ensures any residual failure does not corrupt downstream output.

## Layer 1 — `enhanceAudio` default ON

### Change

[FileTranscribe.tsx:21](../../src/renderer/components/FileTranscribe.tsx#L21):
```diff
-  const [enhanceAudio, setEnhanceAudio] = useState(false)
+  const [enhanceAudio, setEnhanceAudio] = useState(true)
```

### UI copy

Add a help line under the existing checkbox in the FileTranscribe options panel:

> 降低背景噪音與回音，建議多數情境啟用。乾淨錄音可關閉以加快處理速度。

### Rationale

The setting is component-local state, so this is a pure default flip with no migration concerns. DeepFilterNet is a non-destructive operation: clean audio degrades only marginally, while noisy/reverberant audio improves substantially. Performance cost is real but acceptable for the target use case (meetings, interviews, lectures — i.e. audio likely to need it). Users with consistently clean recordings can toggle it off per-job.

## Layer 2 — Decoder configuration

### Change

[whisper.ts:298-307](../../src/main/transcription/whisper.ts#L298-L307) `buildMainCliArgs`:

```diff
 const args = [
   '-m', modelPath,
   '-f', wavPath,
   '-l', 'zh',
   '-ml', '40',
   '-sow',
   '-sns',
+  '-mc', '0',
+  '-tpi', '0.2',
+  '-et', '2.4',
   '-oj',
   '-of', outStem
 ]
```

**Note on `-mc 0` vs `-nc`**: this design originally specified `-nc` (`--no-context`) but verification against the vendored whisper.cpp binary in `vendor/whisper-darwin-arm64/` found `--no-context` absent. `-mc 0` (`--max-context 0`) is the functional equivalent — storing zero text-context tokens means no prior segment text gets fed as initial prompt to the next segment, breaking the same propagation chain. See commit `bc5f089` for the verification trail.

### Comment block update

The existing comment block above the args list will be expanded to document each new flag:

- **`-nc` (`--no-context`)**: do not use the previous segment's transcribed text as initial prompt for the next segment. This breaks the dominant cross-segment loop propagation mechanism. Trade-off: loss of LM-style coherence across segment boundaries (e.g. pronoun resolution, topic continuation). Acceptable here because output is verbatim transcription, paragraph grouping is timestamp-based, and the LLM correction pass operates per-paragraph (not relying on Whisper-internal context for coherence).
- **`-tpi 0.2` (`--temperature-inc`)** and **`-et 2.4` (`--entropy-thold`)**: explicit values matching whisper.cpp defaults. Made explicit so future whisper.cpp updates don't silently change the fallback behavior. Together these enable temperature fallback when the decoder produces low-entropy (repetitive) output — the in-engine retry mechanism that catches the failure before it reaches our pipeline.

### Verification step (during implementation)

Run the vendored `whisper-cli -h` to confirm `-nc`, `-tpi`, `-et` exist with these short forms in the bundled version. If short flags differ, use long forms (`--no-context`, `--temperature-inc`, `--entropy-thold`).

## Layer 3 — Cross-segment safety net

### New function

Add to [hallucination-filter.ts](../../src/main/transcription/hallucination-filter.ts):

```ts
/**
 * Collapse consecutive runs of identical segment text into a single
 * placeholder segment. Catches whisper decoder loops that survive
 * Layer 2 (e.g. a loop confined to a single segment-boundary-free
 * region of one chunk).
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
): {
  segments: TranscriptSegment[]
  collapsedRuns: Array<{
    startMs: number
    endMs: number
    runText: string
    segmentCount: number
    placeholderText: string
  }>
}
```

### Algorithm (single linear scan)

```
i = 0
output = []
collapsedRuns = []
while i < segments.length:
  runStart = i
  runText = segments[i].text.trim()
  while i + 1 < segments.length and segments[i+1].text.trim() == runText:
    i += 1
  runLen = i - runStart + 1
  threshold = (runText.length >= 5) ? 3 : 5
  if runLen >= threshold:
    first = segments[runStart]
    last = segments[i]
    durationS = round((last.endMs - first.startMs) / 1000)
    placeholder = `[Whisper 重複循環，跳過 ${durationS}s × ${runLen} 段]`
    output.push({ startMs: first.startMs, endMs: last.endMs, text: placeholder })
    collapsedRuns.push({
      startMs: first.startMs, endMs: last.endMs,
      runText, segmentCount: runLen, placeholderText: placeholder,
    })
  else:
    output.push(...segments[runStart..i])
  i += 1
return { segments: output, collapsedRuns }
```

### Placeholder format

```
[Whisper 重複循環，跳過 42s × 30 段]
```

Debug-friendly form chosen so logs and visible transcripts both make it obvious what happened, including duration and original segment count. Single-line, square brackets so it's visually distinct from real transcribed content.

### Integration

[file-transcription.ts:732](../../src/main/transcription/file-transcription.ts#L732):

```diff
 const preFilterCount = segments.length
 segments = filterHallucinatedSegments(segments)
 if (segments.length < preFilterCount) {
   fileTranscribeLog('hallucination-filter', { ... })
 }
+
+const { segments: collapsedSegments, collapsedRuns } = collapseRepetitiveRuns(segments)
+segments = collapsedSegments
+if (collapsedRuns.length > 0) {
+  fileTranscribeLog('repetitive-run-collapsed', { jobId, collapsedRuns })
+}
```

Order matters: single-segment filter runs first so its drops can't be miscounted as "the preceding text changed, breaking the run." `collapseRepetitiveRuns` runs **after** the existing log block, so the existing log only reflects single-segment drops and the new `'repetitive-run-collapsed'` log is the sole source of truth for run collapsing.

### Telemetry

When `collapseRepetitiveRuns` collapses one or more runs, log via the existing `fileTranscribeLog`:

```ts
fileTranscribeLog('repetitive-run-collapsed', {
  jobId,
  collapsedRuns: [
    { startMs, endMs, text: runText, segmentCount, placeholderText },
    ...
  ],
})
```

This is the primary signal for measuring how often Layer 3 fires after Layer 1+2 are in place. If it fires zero times across a representative test corpus, Layer 1+2 alone are sufficient and Layer 3 is purely insurance.

### Downstream interactions

**Paragraph grouping** ([file-transcription.ts:743](../../src/main/transcription/file-transcription.ts#L743) `groupIntoParagraphs`): the placeholder segment may be folded into an adjacent paragraph by the existing grouping heuristic (silence-gap based). Implementation must verify behavior; if the placeholder lands inside a paragraph with surrounding real text, that's acceptable — readers can still see "[Whisper 重複循環…]" inline. No special-case handling unless verification reveals a problem.

**LLM correction** ([file-transcription.ts:748-767](../../src/main/transcription/file-transcription.ts#L748-L767)): paragraphs containing the placeholder substring must skip LLM correction, because the correction model would likely "fix" (delete) the placeholder.

Define a single shared marker constant in `hallucination-filter.ts` to keep producer and consumer in sync:

```ts
export const REPETITIVE_RUN_PLACEHOLDER_PREFIX = '[Whisper 重複循環，跳過'
```

Producer: `collapseRepetitiveRuns` builds the placeholder text starting with this prefix. Consumer: file-transcription.ts checks `p.text.includes(REPETITIVE_RUN_PLACEHOLDER_PREFIX)` before sending each paragraph to LLM correction. Skipped paragraphs pass through unchanged.

## Testing

### Unit tests — new file `src/main/transcription/hallucination-filter.test.ts`

Vitest. Cases:

1. Empty input → empty output.
2. Single segment → unchanged.
3. **User's real case**: 30 consecutive `{startMs: i*1000, endMs: i*1000 + 1000, text: "在這裡面上的設計"}` → collapsed to one placeholder spanning the full range.
4. Short text "對對對" repeated 5 times → collapsed (boundary, exactly meets threshold for ≤4 chars).
5. Short text "對對對" repeated 4 times → preserved (below threshold).
6. Long text "在這裡面上的設計" repeated 3 times → collapsed (boundary for ≥5 chars).
7. Long text "在這裡面上的設計" repeated 2 times → preserved.
8. Two runs separated by one different segment: A×5 | B×1 | A×5 → output is `[placeholder]`, B, `[placeholder]` (the intervening segment breaks the run).
9. Placeholder timestamps span exactly `firstSeg.startMs` to `lastSeg.endMs`.
10. Whitespace-only difference in run text (e.g. `"hi"` vs `"hi "`) — comparison is on `.trim()`, so these count as same.
11. Mixed: 2 unique segments + 30-run + 2 unique segments → unique segments preserved, run collapsed.

### Manual integration verification

Use the user's real audio file containing the 06:00-06:42 hallucination passage. Compare three variants on the same input:

- **Baseline** (current `main`): expect ~30 segments of "在這裡面上的設計"
- **Layer 2 only** (`-nc` enabled, Layer 3 not yet wired): expect significantly fewer repetitions (target: ≤ 3-5 segments). If still ~30, `-nc` flag may not be applied — investigate.
- **Layer 1+2+3** (full): expect either real transcription (if Layer 1 enhancement helps Whisper actually decode the passage) or a single placeholder segment. Either outcome is acceptable.

Audio file is **not** committed to the repo (privacy) — verification is local-only.

## Out of scope (possible follow-ups)

- Auto-detection of noisy audio to selectively enable Layer 1 enhancement (Layer 4-style addition). Defer until we have evidence Layer 1's CPU cost is a real problem for clean-audio users.
- Density-window cross-segment detection (catches runs interrupted by spurious one-off segments). Defer until Layer 3's strict-consecutive form is shown insufficient.
- Larger Whisper model recommendation in UI. Outside this spec's scope (model selection is a separate concern).
- Re-running Whisper on a hallucinated passage with different parameters to attempt recovery. Significant complexity for uncertain benefit.

## Files touched

- `src/main/transcription/whisper.ts` — Layer 2 args + comment expansion
- `src/main/transcription/hallucination-filter.ts` — Layer 3 new function
- `src/main/transcription/file-transcription.ts` — Layer 3 wiring + LLM-correction guard
- `src/renderer/components/FileTranscribe.tsx` — Layer 1 default flip + UI copy
- `src/main/transcription/hallucination-filter.test.ts` — new test file

## Risks

- **`-nc` reduces cross-segment LM coherence.** Could subtly degrade quality on long-form coherent narration where Whisper benefits from prior context (e.g. anaphora). Mitigation: paragraph-level LLM correction (already in pipeline) recovers most coherence. Acceptable trade-off for verbatim transcription.
- **Layer 1 default ON adds CPU cost for all users.** Acceptable because the target use case is noisy real-world recordings; clean-audio users can toggle off.
- **Placeholder masks real audio content in the affected window.** This is by design — the alternative (keeping hallucinated text) is worse. The placeholder makes the failure visible and points at the original timestamp range so the user can re-listen if needed.
- **Whisper.cpp flag names may differ in vendored version.** Verification step in Layer 2 catches this before merge.
