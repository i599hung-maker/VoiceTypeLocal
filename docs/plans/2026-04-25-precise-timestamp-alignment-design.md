# Precise Timestamp Alignment Design

## Summary

Add wav2vec2-CTC forced alignment as a post-processing step after Whisper
transcription, so segment / paragraph timestamps land within ~20–50ms of true
audio position instead of Whisper's ~0.5–2s drift. Achieves WhisperX-class
precision while staying 100% local and using only npm-distributable runtimes
(no new vendored binaries).

## Problem

Current pipeline relies on Whisper's self-predicted timestamp tokens. On
silent / low-energy regions, Whisper hallucinates phrases aligned to its
internal 30-second window boundaries (visible as `[00:00:00] / [00:00:30] /
[00:01:00]` clusters), and even on real speech the per-segment timestamps
drift by hundreds of milliseconds because they are estimates derived from
token probabilities rather than acoustic alignment.

## Goal

Replace Whisper's per-segment timestamps with timestamps from a separate
acoustic-alignment pass:

1. Whisper continues to provide the **text** (its strength).
2. wav2vec2-CTC provides per-character **timing** by running on the same
   audio and producing CTC posteriors.
3. CTC Viterbi forced alignment maps Whisper's text to wav2vec2's posteriors,
   producing precise per-character ms positions.
4. Aggregate up: each Whisper segment's `startMs` becomes its first
   character's start; its `endMs` becomes its last character's end. Same
   text, precise timing.

Out of scope: introducing a new "word" granularity in the UI. Existing
逐句 / 段落 / 純文字 views stay; they just get accurate timestamps.

## Architecture

```
ffmpeg decode → WAV
  ↓
(opt) DeepFilterNet enhance → WAV
  ↓
for each 5-min chunk:
  whisper.cpp transcribe → segments (rough timestamps + text)
  ★ wav2vec2 forced align → segments (precise timestamps + same text)
  merge with dedup
  ↓
filter hallucinations
  ↓
group into paragraphs (now uses precise timestamps → pause detection more reliable)
  ↓
save
```

Forced alignment runs **per chunk**, reusing the chunk's WAV buffer that's
already in memory from `readWavSliceAsWav`. Each chunk's alignment is
independent — no cross-chunk state to manage.

The alignment step is **always-on** when the model is available. There is
no UI toggle. If the model isn't downloaded yet, the user must explicitly
download it from `Settings → 模型管理 → 檔案轉錄模型`. Transcription
attempted without the model produces a toast error pointing to that
location (no inline auto-download dialog).

## Components

### New: `src/main/transcription/forced-alignment.ts`

Pure functions, no Electron dependencies → unit-testable.

```typescript
interface CharTimestamp {
  char: string
  startMs: number
  endMs: number
}

interface AlignmentSession {
  ortSession: ort.InferenceSession
  vocab: Map<string, number>      // char → token id
  reverseVocab: string[]          // token id → char
  blankTokenId: number
  sampleRate: 16000
  hopMs: number                   // ms per CTC frame (typically 20)
}

// Load ONNX model and vocabulary once; reused across chunks.
export async function loadAlignmentSession(modelPath: string, vocabPath: string): Promise<AlignmentSession>

// Run wav2vec2 inference + CTC Viterbi alignment.
// Returns one entry per character in `text`, monotonically ordered.
export async function forcedAlign(
  wavBuffer: Buffer,           // 16kHz mono PCM (same format whisper consumes)
  text: string,                // concatenated text from one chunk's segments
  session: AlignmentSession
): Promise<CharTimestamp[]>

// Re-time existing segments by mapping each segment's text range
// to char timestamps. Pure transform.
export function applyAlignmentToSegments(
  segments: TranscriptSegment[],
  charTimestamps: CharTimestamp[]
): TranscriptSegment[]
```

### New: `src/main/transcription/forced-aligner.ts`

`ForcedAlignerManager` class, parallel structure to `WhisperManager`.
Owns model lifecycle: download, lazy ONNX session creation, status
queries.

```typescript
class ForcedAlignerManager {
  isModelDownloaded(): boolean
  async downloadModel(onProgress?: (p: number) => void): Promise<void>
  async getOrCreateSession(): Promise<AlignmentSession>  // lazy load
  async forcedAlign(wavBuffer: Buffer, text: string): Promise<CharTimestamp[]>
}
```

Model files live in `app.getPath('userData')/models/alignment/`, mirroring
the whisper model storage pattern.

### Modified: `src/main/transcription/file-transcription.ts`

In the per-chunk loop (currently lines 525–604), insert the alignment step
**after** `whisperManager.transcribeFileWithSegments` and **before**
`mergeWithDedup`:

```typescript
let chunkSegments = result.segments
try {
  const text = chunkSegments.map(s => s.text).join('')
  const charTimestamps = await forcedAligner.forcedAlign(chunkWav, text)
  chunkSegments = applyAlignmentToSegments(chunkSegments, charTimestamps)
} catch (error) {
  // Decision 3: graceful fallback — keep whisper timestamps, log, mark.
  fileTranscribeLog('alignment.fallback', { jobId, chunk: i + 1, error })
  alignmentFailedChunks++
}
```

Then the existing `globalized` step (offset by chunk start) runs as before.

### Modified: `FileTranscriptionRecord`

Add a new field to track when alignment failed for some chunks, so the UI
can show a warning badge:

```typescript
interface FileTranscriptionRecord {
  // ... existing fields
  alignmentStatus: 'aligned' | 'partial' | 'fallback'
  // 'aligned'  → all chunks aligned successfully
  // 'partial'  → some chunks fell back to whisper timestamps
  // 'fallback' → no chunks aligned (model unavailable, or all chunks failed)
}
```

This is a new field — old records won't have it. Renderer treats missing
field as `'fallback'` for safety.

## Data Flow: Forced Alignment Internals

For one chunk:

1. **Audio prep** — wav2vec2 expects 16kHz mono float32. The chunk WAV
   from `readWavSliceAsWav` is already 16kHz mono int16. Convert int16 →
   float32 in `[-1, 1]` range. Skip if already in float32.

2. **Inference** — feed audio tensor `[1, T_audio]` into ONNX session.
   Output is `[1, T_frames, V_vocab]` of CTC logits. Each frame
   represents ~20ms (model-specific stride).

3. **Log-softmax** — convert logits to log probabilities along vocab axis.

4. **Tokenize text** — convert each character of input text to its vocab
   token ID. Unknown characters (outside model's vocab) get a placeholder
   that we'll handle conservatively (interpolate timestamp).

5. **CTC Viterbi** — classic forced alignment trellis.
   `trellis[t][s]` = log-prob of best path that emits chars `0..s` by
   frame `t`. Three transitions per cell:
   - stay on blank (consume frame, no char advance)
   - emit current char (consume frame, advance char)
   - stay on current char (CTC repeat — same char, no char advance)

6. **Backtrack** — recover the optimal path. For each char, record the
   frame where it first emerged → its `startMs`. The next char's
   `startMs` (or end-of-audio) is this char's `endMs`.

7. **Map back to segments** — walk the segments list; each segment
   consumes its character count from the char-timestamp stream.

## Model Choice

- **Model**: `jonatasgrosman/wav2vec2-large-xlsr-53-chinese-zh-cn`
- **Quantization**: INT8 dynamic quantization
- **Size**: ~300MB
- **Vocabulary**: ~5000 Chinese characters + special tokens (blank, pad, unk)
- **Frame stride**: 20ms

Rationale: this is the WhisperX default for Chinese alignment, validated
in the wild. INT8 quantization is sufficient because forced alignment
uses CTC posterior **peak positions**, which are robust to quantization
(unlike recognition decisions). FP16 (~600MB) was considered but on Mac
CPU it gets cast to FP32 internally → 2× the disk for zero speed or
precision benefit.

The pre-exported INT8 ONNX file + `vocab.json` are downloaded from a
mirror we control (TBD: HuggingFace direct, or self-host on a CDN —
decided at implementation time based on download reliability).

## Distribution: Manual Download via Settings

The model is **not** bundled in the app installer. All downloads are
explicit user actions in `Settings → 模型管理`. There is no inline
"first transcription prompts download" flow.

Settings → 模型管理 tab is restructured into **three sections**, so all
downloadable assets live in one place:

1. **語音辨識模型** — existing whisper models (no functional change,
   just relabeled / regrouped under a section header).
2. **LLM 修正模型** — the existing `<LocalModelPanel />`, **moved here
   from the LLM 修正 tab**.
3. **檔案轉錄模型** *(NEW)* — the wav2vec2 alignment model.

Each section uses the same card/row structure: name · size · status badge ·
action button (下載 / 刪除 / 取消). Where practical, refactor the existing
whisper-model row + LocalModelPanel into a shared `<ModelDownloadCard />`
component — but this is implementation-time hygiene, not a hard requirement.

**LLM 修正 tab** loses its `<LocalModelPanel />`. Replace with a one-line
status hint:

> 本地 LLM 模型：✓ 已下載  /  ⚠ 未下載 [前往模型管理]

So users discover the download requirement without leaving the tab.

### What happens when transcription needs an undownloaded model

When the user clicks "開始轉錄" and the alignment model isn't present:

- Show toast: *「請先到 設定 → 模型管理 → 檔案轉錄模型 下載精準時間戳模型」*
- Toast includes a "前往下載" action that opens Settings on the right tab
- Transcription does **not** start (we don't silently fall back to no-alignment)

This matches the user's stated preference: all downloads are user-initiated
and visible in one place.

## Failure Handling

Decision 3: per-chunk graceful fallback.

| Failure mode | Handling |
|---|---|
| Model file missing | **Block transcription** — toast points user to Settings → 模型管理 → 檔案轉錄模型. Do NOT silently fall back. |
| ONNX session creation fails after model is present | Skip alignment for whole job → `alignmentStatus = 'fallback'`, log error |
| Per-chunk inference throws | Log, keep whisper timestamps for that chunk, increment counter |
| Character count mismatch (alignment returned wrong number of chars) | Log, fall back for that chunk |
| Per-chunk timeout (e.g., 60s) | Log, fall back for that chunk |

Result aggregation:
- 0 chunks failed → `'aligned'`
- 1+ chunks failed but ≥1 succeeded → `'partial'`
- All chunks failed (or model unavailable) → `'fallback'`

## UI Changes

### Result view ([FileTranscribe.tsx](src/renderer/components/FileTranscribe.tsx))

Add a small badge next to the existing `whisperModel` badge:

- `alignmentStatus === 'aligned'` → no badge (default; precision is the new normal)
- `alignmentStatus === 'partial'` → amber badge `⚠ 部分時間戳精準對齊失敗`
- `alignmentStatus === 'fallback'` → amber badge `⚠ 使用 Whisper 預估時間（未對齊）`

### IdlePanel ([FileTranscribe.tsx](src/renderer/components/FileTranscribe.tsx))

No new checkbox. Alignment is always-on if the model is downloaded; if not,
the start button click produces the toast described in Distribution above.
The existing 「音訊增強」 / 「保留音訊檔」 / 「LLM 修正」 checkboxes stay unchanged.

### Settings → 模型管理 tab restructure

Reorganize from a single "Whisper 模型" block into three labeled sections:

```
模型管理
  ├─ 語音辨識模型           ← existing whisper rows, regrouped
  │    ├─ Tiny / Base / Small / Medium / Large v3 Turbo / ...
  ├─ LLM 修正模型           ← <LocalModelPanel /> moved from LLM 修正 tab
  │    └─ Gemma 4 (or whichever model is configured)
  └─ 檔案轉錄模型           ← NEW
       └─ 精準時間戳對齊模型 (~300MB)
```

Each section gets a `<h3>` header. Optionally extract a shared
`<ModelDownloadCard />` to unify the row UI across all three sections.

### Settings → LLM 修正 tab

Remove the `<LocalModelPanel />` block. Replace with a compact status
indicator showing whether the model is downloaded, with a link
"前往模型管理" that opens the 模型管理 tab. Everything else in the LLM 修正
tab (toggle cards, writing style, custom prompt mode) stays unchanged.

### Settings → 一般 / 語音辨識 / 快捷鍵 tabs

No changes.

## Old Records

Decision 4: old records are not re-aligned. No "重新對齊" button. Old
records simply have `alignmentStatus = undefined` (treated as `'fallback'`
in renderer for badge display). No migration job, no retroactive work.

## Files Changed

| File | Change |
|------|--------|
| `package.json` | Add `onnxruntime-node` dependency |
| `src/main/transcription/forced-alignment.ts` | **NEW** — pure align functions + Viterbi |
| `src/main/transcription/forced-aligner.ts` | **NEW** — `ForcedAlignerManager` class |
| `src/main/transcription/file-transcription.ts` | Add alignment step in chunk loop; populate `alignmentStatus`; pre-flight check that aligner model exists before chunking begins |
| `src/main/ipc.ts` | Wire IPC for alignment-model download / status / delete (mirror existing whisper-model IPC) |
| `src/main/store.ts` | Persist `alignmentStatus` field on records |
| `src/preload/index.ts` | Expose alignment-model APIs to renderer |
| `src/renderer/hooks/useIPC.ts` | Hook for alignment-model state + progress |
| `src/renderer/components/FileTranscribe.tsx` | Status badge in result view; toast + Settings link when start is blocked by missing model |
| `src/renderer/components/Settings.tsx` | Restructure 模型管理 tab into three sections; remove `<LocalModelPanel />` from LLM 修正 tab and add a status hint with link instead |
| `src/renderer/components/LocalModelPanel.tsx` | (no rewrite needed) just rendered from new location; possibly extract shared `<ModelDownloadCard />` |
| `src/renderer/components/AlignmentModelPanel.tsx` | **NEW** — alignment-model row, parallel structure to `LocalModelPanel` |
| `src/shared/types.ts` | Add `alignmentStatus` field; alignment-model IPC types and status enum |
| `tests/main/forced-alignment.test.ts` | **NEW** — unit tests for Viterbi |
| `electron-builder.yml` | Verify `onnxruntime-node` native binaries are packaged correctly for darwin-arm64 + win32-x64 |

## Testing

Unit tests for the pure helpers:

- **`forcedAlign` deterministic test**: feed a known WAV + text + a small
  reference ONNX model (or a mocked session that returns canned posteriors)
  → assert character timestamps fall within expected ranges.
- **`applyAlignmentToSegments`**: pure transform, easy property tests
  (segment boundaries should be monotone, total duration preserved).
- **CTC Viterbi numerical test**: hand-build a small posterior matrix where
  the optimal alignment is obvious; assert the algorithm finds it.
- **Hallucination interaction**: ensure alignment runs **before**
  hallucination filter, so filtered segments don't pollute the alignment
  trellis with phantom characters.

End-to-end manual test:

- Pick 3–5 files spanning: clean studio audio, noisy mobile recording,
  music-heavy podcast, long silence at start. Eyeball-verify timestamps
  before/after on the audio scrubber.
- Verify Windows behavior after Mac development: confirm `onnxruntime-node`
  loads correctly under electron-builder's win32 packaging.

## Open Questions (resolved during implementation)

- Exact ONNX file source (HuggingFace direct vs self-hosted mirror) —
  decide based on download reliability across regions
- Whether to extract a shared `<ModelDownloadCard />` for the three
  sections in 模型管理, or keep `LocalModelPanel` + `AlignmentModelPanel`
  + whisper rows as three separate implementations
- Whether to expose a `--no-alignment` debug flag in dev builds for
  benchmarking against whisper-only baseline

## Non-Goals

- Word-level UI granularity (字級 / 詞級 hover-to-highlight). Internal
  char timestamps stay internal; UI continues to show 逐句 / 段落.
- Re-aligning old records.
- Supporting non-Chinese alignment (English / Japanese / etc.). Scope is
  Chinese-first; the model loaded is Chinese-only. If multi-language
  support is needed later, swap the model based on detected language.
- Replacing the hallucination filter. Alignment doesn't fix Whisper's
  text-level hallucinations, only their timing. The hallucination filter
  in `hallucination-filter.ts` stays.
