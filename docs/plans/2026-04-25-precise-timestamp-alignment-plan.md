# Precise Timestamp Alignment Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add wav2vec2-CTC forced alignment so file-transcription segment timestamps land within ~20–50ms of true audio position instead of Whisper's ~0.5–2s drift.

**Architecture:** After Whisper produces text+rough timestamps for each 5-min chunk, run a Chinese wav2vec2-CTC ONNX model (via `onnxruntime-node`) on the same chunk. Use a CTC Viterbi pass to align Whisper's text characters to the model's posteriors, then overwrite each Whisper segment's `startMs`/`endMs` with the first/last aligned character's timestamps. Model is downloaded manually by user from `Settings → 模型管理 → 檔案轉錄模型`.

**Tech Stack:** TypeScript, Electron 26+, `onnxruntime-node` (npm-distributable, prebuilt for darwin-arm64 + win32-x64), wav2vec2 INT8 ONNX (~300MB) hosted on HuggingFace.

**Reference:** [docs/plans/2026-04-25-precise-timestamp-alignment-design.md](./2026-04-25-precise-timestamp-alignment-design.md)

---

## Pre-requisite: Hosted INT8 ONNX model

Before Task 7 onwards can be tested end-to-end, an INT8-quantized ONNX export of `jonatasgrosman/wav2vec2-large-xlsr-53-chinese-zh-cn` must exist at a stable URL. Two routes:

1. **Use existing community export** — search HF Hub for `wav2vec2-large-xlsr-53-chinese-zh-cn-onnx` etc. If found, record URL + sha256.
2. **Self-publish** — one-time: `optimum-cli export onnx --model jonatasgrosman/wav2vec2-large-xlsr-53-chinese-zh-cn ./out`, then `onnxruntime.quantization.quantize_dynamic` for INT8. Upload `model.onnx` + `vocab.json` to a HF dataset under your account.

Output of this prerequisite: two URLs (model + vocab) + their byte sizes. Hardcode in Task 8.

---

## Task 1: Install onnxruntime-node + smoke test

**Files:**
- Modify: `package.json`
- Create: `scripts/check-onnxruntime.mjs`

- [ ] **Step 1: Install package**

```bash
npm install onnxruntime-node
```

Expected: package added to `dependencies`. Note the version installed.

- [ ] **Step 2: Create smoke-test script**

Create `scripts/check-onnxruntime.mjs`:

```javascript
import * as ort from 'onnxruntime-node'

console.log('onnxruntime-node version:', ort.env.versions.common)
console.log('available providers:', ort.env.wasm ? 'wasm available' : 'no wasm')
console.log('platform:', process.platform, process.arch)
console.log('OK')
```

- [ ] **Step 3: Run smoke test**

```bash
node scripts/check-onnxruntime.mjs
```

Expected: prints version + platform info + "OK" without errors. If it fails to load the native binding, stop and investigate before proceeding (likely arch mismatch).

- [ ] **Step 4: Commit**

```bash
git add package.json package-lock.json scripts/check-onnxruntime.mjs
git commit -m "chore: add onnxruntime-node dependency for forced alignment"
```

---

## Task 2: Add shared types for alignment

**Files:**
- Modify: `src/shared/types.ts`

- [ ] **Step 1: Add `alignmentStatus` to `FileTranscriptionRecord`**

Find `interface FileTranscriptionRecord` in `src/shared/types.ts`. Add this field (optional for backward-compat with old records):

```typescript
export type AlignmentStatus = 'aligned' | 'partial' | 'fallback'

export interface FileTranscriptionRecord {
  // ... existing fields
  alignmentStatus?: AlignmentStatus  // undefined for records created before this feature
}
```

- [ ] **Step 2: Add IPC channel constants**

Find the `IPC` constant. Add these channels (mirror existing whisper channels):

```typescript
export const IPC = {
  // ... existing channels
  ALIGNMENT_MODEL_STATUS: 'alignment-model:status',
  ALIGNMENT_MODEL_DOWNLOAD: 'alignment-model:download',
  ALIGNMENT_MODEL_CANCEL_DOWNLOAD: 'alignment-model:cancel-download',
  ALIGNMENT_MODEL_DELETE: 'alignment-model:delete',
  ALIGNMENT_MODEL_PROGRESS: 'alignment-model:progress',
} as const
```

- [ ] **Step 3: Add `AlignmentModelStatus` type**

```typescript
export interface AlignmentModelStatus {
  state: 'not-downloaded' | 'downloading' | 'ready' | 'error'
  progress?: number       // 0-100, only when downloading
  bytesDownloaded?: number
  totalBytes?: number
  error?: string
}
```

- [ ] **Step 4: Build to verify types compile**

```bash
npx tsc --noEmit
```

Expected: no new TypeScript errors.

- [ ] **Step 5: Commit**

```bash
git add src/shared/types.ts
git commit -m "types: add alignment status + IPC types for forced alignment"
```

---

## Task 3: Pure CTC Viterbi alignment function

**Files:**
- Create: `src/main/transcription/forced-alignment.ts`
- Create: `tests/main/forced-alignment-viterbi.test.ts`

This task delivers the algorithm only. ONNX inference is added in later tasks.

- [ ] **Step 1: Write failing test for CTC trellis on a hand-built posterior matrix**

Create `tests/main/forced-alignment-viterbi.test.ts`:

```typescript
import { describe, it, expect } from 'vitest'
import { buildCtcTrellis, backtrackCtcTrellis } from '../../src/main/transcription/forced-alignment'

// 6 frames, vocab = [blank, A, B, C], target = "ABC"
// Posteriors are log-probs designed so that:
//   frames 0-1 emit A, frames 2-3 blank, frame 4 emits B, frame 5 emits C
function makePosteriors(): Float32Array {
  const T = 6, V = 4
  const m = new Float32Array(T * V).fill(Math.log(0.001))
  const set = (t: number, v: number, p: number) => { m[t * V + v] = Math.log(p) }
  set(0, 1, 0.9); set(1, 1, 0.9)         // A
  set(2, 0, 0.9); set(3, 0, 0.9)         // blank
  set(4, 2, 0.9)                          // B
  set(5, 3, 0.9)                          // C
  return m
}

describe('CTC Viterbi forced alignment', () => {
  it('aligns ABC to expected frames on a clean posterior matrix', () => {
    const posteriors = makePosteriors()
    const tokens = [1, 2, 3]  // A, B, C
    const blankId = 0
    const T = 6, V = 4

    const trellis = buildCtcTrellis(posteriors, T, V, tokens, blankId)
    const path = backtrackCtcTrellis(trellis, posteriors, T, V, tokens, blankId)

    // Expected: A at frame 0 (first emission), B at frame 4, C at frame 5
    expect(path).toEqual([0, 4, 5])
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

```bash
npx vitest run tests/main/forced-alignment-viterbi.test.ts
```

Expected: FAIL — file/exports do not exist.

- [ ] **Step 3: Implement `buildCtcTrellis` and `backtrackCtcTrellis`**

Create `src/main/transcription/forced-alignment.ts`:

```typescript
/**
 * Pure functions for CTC forced alignment.
 * No Electron / fs / ONNX dependencies → unit-testable in isolation.
 */

const NEG_INF = -1e30  // Float32 won't survive -Infinity in arithmetic

/**
 * Build the Viterbi trellis for CTC forced alignment.
 *
 * @param emission  Flat [T*V] log-probability matrix (row-major: emission[t*V + v])
 * @param T         Number of audio frames
 * @param V         Vocabulary size
 * @param tokens    Token IDs of the target text, length N
 * @param blankId   The CTC blank token ID
 * @returns Flat [T*N] trellis (row-major), with -inf for unreachable cells
 */
export function buildCtcTrellis(
  emission: Float32Array,
  T: number,
  V: number,
  tokens: number[],
  blankId: number
): Float32Array {
  const N = tokens.length
  if (N === 0 || T === 0) return new Float32Array(0)

  const trellis = new Float32Array(T * N).fill(NEG_INF)
  // Initial: frame 0 emits first token
  trellis[0 * N + 0] = emission[0 * V + tokens[0]]

  for (let t = 1; t < T; t++) {
    for (let s = 0; s < N; s++) {
      // Transition 1: stay on token s (consume blank or repeat current char)
      const stay = trellis[(t - 1) * N + s] + Math.max(
        emission[t * V + blankId],
        emission[t * V + tokens[s]]
      )
      // Transition 2: advance from token s-1 (emit current char for first time)
      const advance = s > 0
        ? trellis[(t - 1) * N + (s - 1)] + emission[t * V + tokens[s]]
        : NEG_INF
      trellis[t * N + s] = Math.max(stay, advance)
    }
  }
  return trellis
}

/**
 * Backtrack the trellis to recover the optimal alignment path.
 * @returns For each token (length N), the frame index of its first emission.
 */
export function backtrackCtcTrellis(
  trellis: Float32Array,
  emission: Float32Array,
  T: number,
  V: number,
  tokens: number[],
  blankId: number
): number[] {
  const N = tokens.length
  if (N === 0 || T === 0) return []

  const firstEmission = new Array<number>(N).fill(0)
  let s = N - 1
  // The optimal end is at trellis[T-1, N-1]
  firstEmission[s] = T - 1  // tentative; we'll refine as we walk back

  for (let t = T - 1; t > 0 && s >= 0; t--) {
    if (s === 0) continue  // first token can't advance further
    const prevStay = trellis[(t - 1) * N + s]
    const prevAdvance = trellis[(t - 1) * N + (s - 1)]
    const tookAdvance = prevAdvance + emission[t * V + tokens[s]] >=
                        prevStay + Math.max(emission[t * V + blankId], emission[t * V + tokens[s]])
    if (tookAdvance) {
      firstEmission[s] = t  // s emitted at frame t
      s -= 1
    }
  }
  if (s === 0) firstEmission[0] = 0  // first token always emits at frame 0 in this formulation
  return firstEmission
}
```

- [ ] **Step 4: Run test to verify it passes**

```bash
npx vitest run tests/main/forced-alignment-viterbi.test.ts
```

Expected: PASS.

- [ ] **Step 5: Add edge-case test (empty input, single char)**

Append to test file:

```typescript
describe('CTC Viterbi edge cases', () => {
  it('returns empty for empty tokens', () => {
    const t = buildCtcTrellis(new Float32Array(0), 0, 0, [], 0)
    expect(t.length).toBe(0)
  })

  it('handles single char text', () => {
    const V = 2
    const emission = new Float32Array([Math.log(0.5), Math.log(0.5), Math.log(0.1), Math.log(0.9)])
    const trellis = buildCtcTrellis(emission, 2, V, [1], 0)
    const path = backtrackCtcTrellis(trellis, emission, 2, V, [1], 0)
    expect(path).toEqual([0])
  })
})
```

- [ ] **Step 6: Run all tests, then commit**

```bash
npx vitest run tests/main/forced-alignment-viterbi.test.ts
git add src/main/transcription/forced-alignment.ts tests/main/forced-alignment-viterbi.test.ts
git commit -m "feat(alignment): add pure CTC Viterbi forced alignment"
```

---

## Task 4: Audio buffer prep utility (int16 PCM → float32)

**Files:**
- Modify: `src/main/transcription/forced-alignment.ts`
- Create: `tests/main/forced-alignment-audio-prep.test.ts`

- [ ] **Step 1: Write failing test**

Create `tests/main/forced-alignment-audio-prep.test.ts`:

```typescript
import { describe, it, expect } from 'vitest'
import { wavBufferToFloat32 } from '../../src/main/transcription/forced-alignment'

function makeWavWithSamples(samples: number[]): Buffer {
  // Minimal 16-bit PCM mono 16kHz WAV
  const dataBytes = samples.length * 2
  const buf = Buffer.alloc(44 + dataBytes)
  buf.write('RIFF', 0)
  buf.writeUInt32LE(36 + dataBytes, 4)
  buf.write('WAVE', 8)
  buf.write('fmt ', 12)
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)         // PCM
  buf.writeUInt16LE(1, 22)         // mono
  buf.writeUInt32LE(16000, 24)     // sample rate
  buf.writeUInt32LE(32000, 28)     // byte rate
  buf.writeUInt16LE(2, 32)         // block align
  buf.writeUInt16LE(16, 34)        // bits/sample
  buf.write('data', 36)
  buf.writeUInt32LE(dataBytes, 40)
  for (let i = 0; i < samples.length; i++) buf.writeInt16LE(samples[i], 44 + i * 2)
  return buf
}

describe('wavBufferToFloat32', () => {
  it('converts int16 PCM to float32 in [-1, 1]', () => {
    const wav = makeWavWithSamples([0, 16384, -16384, 32767, -32768])
    const f = wavBufferToFloat32(wav)
    expect(f.length).toBe(5)
    expect(f[0]).toBeCloseTo(0, 5)
    expect(f[1]).toBeCloseTo(0.5, 2)
    expect(f[2]).toBeCloseTo(-0.5, 2)
    expect(f[3]).toBeCloseTo(1, 2)
    expect(f[4]).toBeCloseTo(-1, 2)
  })
})
```

- [ ] **Step 2: Verify failure**

```bash
npx vitest run tests/main/forced-alignment-audio-prep.test.ts
```

Expected: FAIL.

- [ ] **Step 3: Implement `wavBufferToFloat32` in `forced-alignment.ts`**

Append to `src/main/transcription/forced-alignment.ts`:

```typescript
/**
 * Convert a 16-bit PCM mono WAV buffer to float32 samples in [-1, 1].
 * Skips the 44-byte WAV header and reads only the data section.
 */
export function wavBufferToFloat32(wav: Buffer): Float32Array {
  // Locate "data" chunk; standard WAVs put it at offset 36 with 4-byte size at 40.
  // Robust scan in case there are extra chunks before data:
  let dataOffset = -1
  let dataSize = 0
  for (let i = 12; i < wav.length - 8; i++) {
    if (wav.toString('ascii', i, i + 4) === 'data') {
      dataSize = wav.readUInt32LE(i + 4)
      dataOffset = i + 8
      break
    }
  }
  if (dataOffset < 0) throw new Error('WAV: no "data" chunk found')

  const sampleCount = dataSize / 2
  const out = new Float32Array(sampleCount)
  for (let i = 0; i < sampleCount; i++) {
    const v = wav.readInt16LE(dataOffset + i * 2)
    out[i] = v < 0 ? v / 32768 : v / 32767
  }
  return out
}
```

- [ ] **Step 4: Verify pass**

```bash
npx vitest run tests/main/forced-alignment-audio-prep.test.ts
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/main/transcription/forced-alignment.ts tests/main/forced-alignment-audio-prep.test.ts
git commit -m "feat(alignment): add WAV → float32 audio prep utility"
```

---

## Task 5: ONNX session loader

**Files:**
- Modify: `src/main/transcription/forced-alignment.ts`

This task adds the ONNX session creation function. No test (would require a real model file, deferred to manual E2E in Task 16).

- [ ] **Step 1: Add `loadAlignmentSession` function**

Append to `src/main/transcription/forced-alignment.ts`:

```typescript
import * as ort from 'onnxruntime-node'
import { readFileSync } from 'fs'

export interface AlignmentSession {
  ortSession: ort.InferenceSession
  vocab: Map<string, number>
  reverseVocab: string[]
  blankTokenId: number
  unkTokenId: number
  sampleRate: 16000
  hopMs: number  // ms per CTC output frame; wav2vec2 stride is 320 samples @16k = 20ms
}

/**
 * Load the wav2vec2 ONNX model and its vocab.json into an alignment session.
 * `vocabPath` should point at HF tokenizer vocab.json (char → id mapping).
 */
export async function loadAlignmentSession(
  modelPath: string,
  vocabPath: string
): Promise<AlignmentSession> {
  const ortSession = await ort.InferenceSession.create(modelPath, {
    executionProviders: ['cpu'],
    graphOptimizationLevel: 'all',
  })

  const rawVocab = JSON.parse(readFileSync(vocabPath, 'utf8')) as Record<string, number>
  const vocab = new Map<string, number>(Object.entries(rawVocab))
  const reverseVocab: string[] = []
  for (const [k, v] of vocab) reverseVocab[v] = k

  // wav2vec2 conventional: '<pad>' is blank; '<unk>' for unknown
  const blankTokenId = vocab.get('<pad>') ?? vocab.get('[PAD]') ?? 0
  const unkTokenId = vocab.get('<unk>') ?? vocab.get('[UNK]') ?? blankTokenId

  return {
    ortSession,
    vocab,
    reverseVocab,
    blankTokenId,
    unkTokenId,
    sampleRate: 16000,
    hopMs: 20,
  }
}
```

- [ ] **Step 2: Build to verify it compiles**

```bash
npx tsc --noEmit
```

Expected: no errors.

- [ ] **Step 3: Commit**

```bash
git add src/main/transcription/forced-alignment.ts
git commit -m "feat(alignment): add ONNX session loader for wav2vec2"
```

---

## Task 6: Top-level `forcedAlign` (composition)

**Files:**
- Modify: `src/main/transcription/forced-alignment.ts`

- [ ] **Step 1: Add `CharTimestamp` type and `forcedAlign` function**

Append to `src/main/transcription/forced-alignment.ts`:

```typescript
export interface CharTimestamp {
  char: string
  startMs: number
  endMs: number
}

/**
 * Run wav2vec2 inference + CTC Viterbi alignment.
 * Returns one entry per character in `text`. Throws if alignment fails.
 */
export async function forcedAlign(
  wavBuffer: Buffer,
  text: string,
  session: AlignmentSession
): Promise<CharTimestamp[]> {
  if (text.length === 0) return []

  // 1. Audio prep
  const samples = wavBufferToFloat32(wavBuffer)

  // 2. ONNX inference. Most wav2vec2 ONNX exports take input shape [1, T_audio]
  //    and output logits shape [1, T_frames, V_vocab].
  const inputTensor = new ort.Tensor('float32', samples, [1, samples.length])
  const inputName = session.ortSession.inputNames[0]
  const result = await session.ortSession.run({ [inputName]: inputTensor })
  const outputName = session.ortSession.outputNames[0]
  const logits = result[outputName] as ort.Tensor
  const [, T, V] = logits.dims as [number, number, number]
  const logitsData = logits.data as Float32Array

  // 3. Log-softmax along vocab axis (in place into a new Float32Array)
  const emission = new Float32Array(T * V)
  for (let t = 0; t < T; t++) {
    let maxLogit = -Infinity
    for (let v = 0; v < V; v++) {
      const x = logitsData[t * V + v]
      if (x > maxLogit) maxLogit = x
    }
    let sumExp = 0
    for (let v = 0; v < V; v++) sumExp += Math.exp(logitsData[t * V + v] - maxLogit)
    const logZ = maxLogit + Math.log(sumExp)
    for (let v = 0; v < V; v++) emission[t * V + v] = logitsData[t * V + v] - logZ
  }

  // 4. Tokenize text. Unknown chars get the unk token (will still consume a frame
  //    but with neutral probability across vocab).
  const chars = Array.from(text)  // handles surrogate pairs / CJK
  const tokens = chars.map(c => session.vocab.get(c) ?? session.unkTokenId)

  // 5. Sanity check: text length should not exceed available frames
  if (chars.length > T) {
    throw new Error(`alignment: text (${chars.length} chars) longer than audio frames (${T})`)
  }

  // 6. Viterbi
  const trellis = buildCtcTrellis(emission, T, V, tokens, session.blankTokenId)
  const firstFrames = backtrackCtcTrellis(trellis, emission, T, V, tokens, session.blankTokenId)

  // 7. Convert frames → ms; each char's endMs is next char's startMs (or end of audio)
  const out: CharTimestamp[] = []
  for (let i = 0; i < chars.length; i++) {
    const startMs = Math.round(firstFrames[i] * session.hopMs)
    const endMs = i + 1 < chars.length
      ? Math.round(firstFrames[i + 1] * session.hopMs)
      : Math.round(T * session.hopMs)
    out.push({ char: chars[i], startMs, endMs: Math.max(startMs, endMs) })
  }
  return out
}
```

- [ ] **Step 2: Build to verify it compiles**

```bash
npx tsc --noEmit
```

Expected: no errors.

- [ ] **Step 3: Commit**

```bash
git add src/main/transcription/forced-alignment.ts
git commit -m "feat(alignment): add top-level forcedAlign composing inference + Viterbi"
```

---

## Task 7: `applyAlignmentToSegments` utility

**Files:**
- Modify: `src/main/transcription/forced-alignment.ts`
- Create: `tests/main/forced-alignment-apply.test.ts`

- [ ] **Step 1: Write failing test**

Create `tests/main/forced-alignment-apply.test.ts`:

```typescript
import { describe, it, expect } from 'vitest'
import { applyAlignmentToSegments } from '../../src/main/transcription/forced-alignment'
import type { TranscriptSegment } from '../../src/shared/types'

describe('applyAlignmentToSegments', () => {
  it('re-times each segment using char timestamps', () => {
    const segments: TranscriptSegment[] = [
      { startMs: 0, endMs: 3000, text: '你好嗎' },     // 3 chars
      { startMs: 3000, endMs: 5000, text: '我很好' },   // 3 chars
    ]
    const charTimestamps = [
      { char: '你', startMs: 100, endMs: 250 },
      { char: '好', startMs: 250, endMs: 380 },
      { char: '嗎', startMs: 380, endMs: 500 },
      { char: '我', startMs: 1200, endMs: 1340 },
      { char: '很', startMs: 1340, endMs: 1480 },
      { char: '好', startMs: 1480, endMs: 1620 },
    ]
    const out = applyAlignmentToSegments(segments, charTimestamps)
    expect(out).toEqual([
      { startMs: 100, endMs: 500, text: '你好嗎' },
      { startMs: 1200, endMs: 1620, text: '我很好' },
    ])
  })

  it('throws if char count mismatches', () => {
    const segments: TranscriptSegment[] = [{ startMs: 0, endMs: 1000, text: 'hi' }]
    expect(() => applyAlignmentToSegments(segments, [
      { char: 'h', startMs: 0, endMs: 500 },
      // missing 'i'
    ])).toThrow(/char count/)
  })
})
```

- [ ] **Step 2: Verify failure**

```bash
npx vitest run tests/main/forced-alignment-apply.test.ts
```

Expected: FAIL.

- [ ] **Step 3: Implement `applyAlignmentToSegments`**

Append to `src/main/transcription/forced-alignment.ts`:

```typescript
import type { TranscriptSegment } from '../../shared/types'

/**
 * Replace each segment's startMs/endMs with timestamps derived from
 * per-character alignment. Pure transform.
 *
 * Throws if the total char count of segments doesn't match the provided
 * char timestamp array — the caller should fall back to original segments.
 */
export function applyAlignmentToSegments(
  segments: TranscriptSegment[],
  charTimestamps: CharTimestamp[]
): TranscriptSegment[] {
  const totalChars = segments.reduce((sum, s) => sum + Array.from(s.text).length, 0)
  if (totalChars !== charTimestamps.length) {
    throw new Error(
      `alignment: char count mismatch (segments=${totalChars}, aligned=${charTimestamps.length})`
    )
  }

  const out: TranscriptSegment[] = []
  let cursor = 0
  for (const seg of segments) {
    const segChars = Array.from(seg.text)
    if (segChars.length === 0) {
      out.push({ ...seg })
      continue
    }
    const start = charTimestamps[cursor].startMs
    const end = charTimestamps[cursor + segChars.length - 1].endMs
    out.push({ startMs: start, endMs: Math.max(start, end), text: seg.text })
    cursor += segChars.length
  }
  return out
}
```

- [ ] **Step 4: Verify pass**

```bash
npx vitest run tests/main/forced-alignment-apply.test.ts
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/main/transcription/forced-alignment.ts tests/main/forced-alignment-apply.test.ts
git commit -m "feat(alignment): add applyAlignmentToSegments transform"
```

---

## Task 8: `ForcedAlignerManager` class

**Files:**
- Create: `src/main/transcription/forced-aligner.ts`
- Create: `src/shared/alignment-model.ts`

This task wires up model lifecycle: file paths, download, lazy session load.

- [ ] **Step 1: Define the model constants**

Create `src/shared/alignment-model.ts`:

```typescript
/**
 * Wav2vec2 INT8 ONNX model used for Chinese forced alignment.
 *
 * Update these constants when re-hosting the model. Both files are required.
 *
 * ⚠ The URLs below are placeholders. Replace with the actual hosted INT8 ONNX
 *   from the prerequisite step before testing end-to-end.
 */
export const ALIGNMENT_MODEL = {
  modelFileName: 'wav2vec2-zh-cn-int8.onnx',
  vocabFileName: 'wav2vec2-zh-cn-vocab.json',
  modelUrl: 'https://huggingface.co/<ACCOUNT>/<REPO>/resolve/main/wav2vec2-zh-cn-int8.onnx?download=true',
  vocabUrl: 'https://huggingface.co/<ACCOUNT>/<REPO>/resolve/main/vocab.json?download=true',
  expectedModelBytes: 300_000_000,  // approximate, used only for progress UI
  label: '精準時間戳對齊模型',
  sizeMB: 300,
} as const
```

- [ ] **Step 2: Implement `ForcedAlignerManager`**

Create `src/main/transcription/forced-aligner.ts`:

```typescript
import { app } from 'electron'
import { createWriteStream, existsSync, mkdirSync, statSync, unlinkSync } from 'fs'
import { join } from 'path'
import { Readable, Transform } from 'stream'
import { pipeline } from 'stream/promises'
import { ALIGNMENT_MODEL } from '../../shared/alignment-model'
import type { AlignmentModelStatus } from '../../shared/types'
import {
  forcedAlign,
  loadAlignmentSession,
  type AlignmentSession,
  type CharTimestamp,
} from './forced-alignment'

export class ForcedAlignerManager {
  private session: AlignmentSession | null = null
  private downloadAbort: AbortController | null = null
  private currentStatus: AlignmentModelStatus = { state: 'not-downloaded' }

  getModelDir(): string {
    const dir = join(app.getPath('userData'), 'models', 'alignment')
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    return dir
  }

  private modelPath(): string {
    return join(this.getModelDir(), ALIGNMENT_MODEL.modelFileName)
  }
  private vocabPath(): string {
    return join(this.getModelDir(), ALIGNMENT_MODEL.vocabFileName)
  }

  isDownloaded(): boolean {
    return existsSync(this.modelPath()) && existsSync(this.vocabPath())
      && statSync(this.modelPath()).size > 1_000_000
  }

  getStatus(): AlignmentModelStatus {
    if (this.currentStatus.state === 'downloading') return this.currentStatus
    return this.isDownloaded() ? { state: 'ready' } : { state: 'not-downloaded' }
  }

  cancelDownload(): void {
    this.downloadAbort?.abort()
  }

  async download(onProgress?: (s: AlignmentModelStatus) => void): Promise<AlignmentModelStatus> {
    if (this.isDownloaded()) {
      this.currentStatus = { state: 'ready' }
      return this.currentStatus
    }
    this.downloadAbort = new AbortController()
    const signal = this.downloadAbort.signal

    try {
      // Vocab first (small)
      await this.downloadFile(ALIGNMENT_MODEL.vocabUrl, this.vocabPath(), signal)
      // Then model
      await this.downloadFile(ALIGNMENT_MODEL.modelUrl, this.modelPath(), signal, onProgress)
      this.currentStatus = { state: 'ready' }
    } catch (error) {
      this.currentStatus = {
        state: 'error',
        error: error instanceof Error ? error.message : String(error),
      }
    } finally {
      this.downloadAbort = null
    }
    onProgress?.(this.currentStatus)
    return this.currentStatus
  }

  private async downloadFile(
    url: string,
    destination: string,
    signal: AbortSignal,
    onProgress?: (s: AlignmentModelStatus) => void
  ): Promise<void> {
    const tempPath = `${destination}.part-${Date.now()}`
    const response = await fetch(url, { redirect: 'follow', signal })
    if (!response.ok || !response.body) {
      throw new Error(`下載失敗 (HTTP ${response.status})`)
    }
    const total = Number(response.headers.get('content-length') ?? '0')
    let received = 0
    const tap = new Transform({
      transform: (chunk: Buffer, _enc, cb) => {
        received += chunk.length
        if (onProgress && total > 0) {
          this.currentStatus = {
            state: 'downloading',
            progress: Math.min(99, Math.round((received / total) * 100)),
            bytesDownloaded: received,
            totalBytes: total,
          }
          onProgress(this.currentStatus)
        }
        cb(null, chunk)
      },
    })
    await pipeline(
      Readable.fromWeb(response.body as any),
      tap,
      createWriteStream(tempPath)
    )
    if (existsSync(destination)) unlinkSync(destination)
    require('fs').renameSync(tempPath, destination)
  }

  delete(): void {
    if (this.session) {
      this.session = null
    }
    for (const p of [this.modelPath(), this.vocabPath()]) {
      try { unlinkSync(p) } catch { /* ignore */ }
    }
    this.currentStatus = { state: 'not-downloaded' }
  }

  async getOrCreateSession(): Promise<AlignmentSession> {
    if (this.session) return this.session
    if (!this.isDownloaded()) {
      throw new Error('alignment model not downloaded')
    }
    this.session = await loadAlignmentSession(this.modelPath(), this.vocabPath())
    return this.session
  }

  async forcedAlign(wavBuffer: Buffer, text: string): Promise<CharTimestamp[]> {
    const session = await this.getOrCreateSession()
    return forcedAlign(wavBuffer, text, session)
  }
}
```

- [ ] **Step 3: Build to verify it compiles**

```bash
npx tsc --noEmit
```

Expected: no errors.

- [ ] **Step 4: Commit**

```bash
git add src/main/transcription/forced-aligner.ts src/shared/alignment-model.ts
git commit -m "feat(alignment): add ForcedAlignerManager for model lifecycle"
```

---

## Task 9: IPC handlers + preload + renderer hook for alignment model

**Files:**
- Modify: `src/main/ipc.ts`
- Modify: `src/preload/index.ts`
- Modify: `src/renderer/hooks/useIPC.ts`

- [ ] **Step 1: Wire IPC handlers in `src/main/ipc.ts`**

Find where `WhisperManager` is instantiated and IPC handlers like `IPC.MODEL_STATUS` are registered. Add a `ForcedAlignerManager` instance and these handlers (mirroring the whisper pattern):

```typescript
import { ForcedAlignerManager } from './transcription/forced-aligner'
// ... near other singletons:
const forcedAligner = new ForcedAlignerManager()

// In the IPC registration block:
ipcMain.handle(IPC.ALIGNMENT_MODEL_STATUS, () => forcedAligner.getStatus())

ipcMain.handle(IPC.ALIGNMENT_MODEL_DOWNLOAD, async () => {
  return forcedAligner.download(status => {
    getMainWindow()?.webContents.send(IPC.ALIGNMENT_MODEL_PROGRESS, status)
  })
})

ipcMain.handle(IPC.ALIGNMENT_MODEL_CANCEL_DOWNLOAD, () => {
  forcedAligner.cancelDownload()
  return forcedAligner.getStatus()
})

ipcMain.handle(IPC.ALIGNMENT_MODEL_DELETE, () => {
  forcedAligner.delete()
  return forcedAligner.getStatus()
})
```

Also: pass `forcedAligner` to `FileTranscriptionManager` constructor (will be used in Task 11). Update the constructor call accordingly.

- [ ] **Step 2: Expose APIs in preload**

In `src/preload/index.ts`, add to the api object:

```typescript
getAlignmentModelStatus: () => ipcRenderer.invoke(IPC.ALIGNMENT_MODEL_STATUS),
downloadAlignmentModel: () => ipcRenderer.invoke(IPC.ALIGNMENT_MODEL_DOWNLOAD),
cancelAlignmentModelDownload: () => ipcRenderer.invoke(IPC.ALIGNMENT_MODEL_CANCEL_DOWNLOAD),
deleteAlignmentModel: () => ipcRenderer.invoke(IPC.ALIGNMENT_MODEL_DELETE),
onAlignmentModelProgress: (cb: (status: AlignmentModelStatus) => void) => {
  const handler = (_e: unknown, status: AlignmentModelStatus) => cb(status)
  ipcRenderer.on(IPC.ALIGNMENT_MODEL_PROGRESS, handler)
  return () => ipcRenderer.off(IPC.ALIGNMENT_MODEL_PROGRESS, handler)
},
```

Also add the corresponding type declarations (search for `getLocalLLMStatus` to find where the `Window['api']` interface is declared and mirror it).

- [ ] **Step 3: Add renderer hook**

In `src/renderer/hooks/useIPC.ts`, add a hook (mirror `useFileTranscribeProgress` or similar pattern):

```typescript
export function useAlignmentModelStatus() {
  const [status, setStatus] = useState<AlignmentModelStatus>({ state: 'not-downloaded' })

  useEffect(() => {
    let mounted = true
    void window.api.getAlignmentModelStatus().then(s => { if (mounted) setStatus(s) })
    const off = window.api.onAlignmentModelProgress(s => setStatus(s))
    return () => { mounted = false; off() }
  }, [])

  return {
    status,
    download: () => window.api.downloadAlignmentModel(),
    cancel: () => window.api.cancelAlignmentModelDownload(),
    delete: () => window.api.deleteAlignmentModel(),
  }
}
```

- [ ] **Step 4: Build**

```bash
npx tsc --noEmit
```

Expected: no errors.

- [ ] **Step 5: Commit**

```bash
git add src/main/ipc.ts src/preload/index.ts src/renderer/hooks/useIPC.ts
git commit -m "feat(alignment): wire IPC for alignment model status/download/delete"
```

---

## Task 10: Persist `alignmentStatus` on records

**Files:**
- Modify: `src/main/store.ts` (verify no schema enforcement strips unknown fields)

- [ ] **Step 1: Inspect store serialization**

```bash
grep -n "addFileTranscription\|replaceFileTranscription\|fileTranscriptions" /Users/jared/VoiceTypeLocal/src/main/store.ts
```

Read the `addFileTranscription` and `replaceFileTranscription` methods. Verify they store the entire record without filtering keys. If they use `electron-store`'s schema validation that drops unknown fields, add `alignmentStatus` to the schema.

- [ ] **Step 2: If schema is permissive, no change needed; otherwise add field**

Most `electron-store` setups are permissive — `record` is stored verbatim. Confirm this and skip to step 3. If schema is strict, add `alignmentStatus: { type: ['string', 'null'] }` to the relevant section.

- [ ] **Step 3: Commit if any change**

```bash
git add src/main/store.ts
git commit -m "store: allow alignmentStatus on FileTranscriptionRecord"
```

(If no change was needed, skip the commit.)

---

## Task 11: Integrate alignment into `file-transcription.ts`

**Files:**
- Modify: `src/main/transcription/file-transcription.ts`

- [ ] **Step 1: Update the constructor signature**

Add `forcedAligner: ForcedAlignerManager` to `FileTranscriptionManager`'s constructor params. Update the import and the line in `src/main/ipc.ts` where it's instantiated to pass the singleton.

```typescript
// At top of file-transcription.ts:
import type { ForcedAlignerManager } from './forced-aligner'
import { applyAlignmentToSegments } from './forced-alignment'

// In constructor:
constructor(
  private readonly store: StoreManager,
  private readonly whisperManager: WhisperManager,
  private readonly forcedAligner: ForcedAlignerManager,
  private readonly getMainWindow: () => BrowserWindow | null
) { }
```

- [ ] **Step 2: Add pre-flight check in `start()` before kicking off the job**

In `start()`, before the `void this.run(...)` call:

```typescript
if (!this.forcedAligner.isDownloaded()) {
  // Start anyway, but record will end up with alignmentStatus='fallback'.
  // The renderer enforces the harder block via toast before calling start().
  // (Belt-and-suspenders: still allow main-only callers to proceed.)
}
```

(The hard block lives in the renderer per Task 14 — see decision in design doc.)

- [ ] **Step 3: Add the alignment step inside the chunk loop**

Find the chunk loop in `run()` (around line 525). After:

```typescript
const result = await this.whisperManager.transcribeFileWithSegments(...)
chunkSegments = result.segments
```

Insert:

```typescript
// Forced-alignment pass: re-time chunkSegments using wav2vec2.
let chunkAlignmentOk = false
if (this.forcedAligner.isDownloaded()) {
  try {
    const text = chunkSegments.map(s => s.text).join('')
    if (text.length > 0) {
      const charTimestamps = await this.forcedAligner.forcedAlign(chunkWav, text)
      chunkSegments = applyAlignmentToSegments(chunkSegments, charTimestamps)
      chunkAlignmentOk = true
    } else {
      chunkAlignmentOk = true  // empty chunk counts as "no alignment needed", not failure
    }
  } catch (error) {
    fileTranscribeLog('alignment.fallback', {
      jobId, chunk: i + 1, error: error instanceof Error ? error.message : String(error)
    })
  }
}
if (chunkAlignmentOk) alignedChunks++
else if (this.forcedAligner.isDownloaded()) failedAlignmentChunks++
```

Add these counters before the loop:

```typescript
let alignedChunks = 0
let failedAlignmentChunks = 0
```

- [ ] **Step 4: Compute `alignmentStatus` after the loop**

After the chunk loop completes, before building `record`:

```typescript
let alignmentStatus: 'aligned' | 'partial' | 'fallback' = 'fallback'
if (this.forcedAligner.isDownloaded()) {
  if (failedAlignmentChunks === 0 && alignedChunks > 0) alignmentStatus = 'aligned'
  else if (alignedChunks > 0) alignmentStatus = 'partial'
  else alignmentStatus = 'fallback'
}
```

Then in the `record: FileTranscriptionRecord = { ... }` literal, add `alignmentStatus,`.

- [ ] **Step 5: Build and run all existing tests**

```bash
npx tsc --noEmit
npx vitest run
```

Expected: types pass, no test regressions.

- [ ] **Step 6: Commit**

```bash
git add src/main/transcription/file-transcription.ts src/main/ipc.ts
git commit -m "feat(alignment): integrate forced alignment into per-chunk pipeline"
```

---

## Task 12: AlignmentModelPanel component

**Files:**
- Create: `src/renderer/components/AlignmentModelPanel.tsx`

- [ ] **Step 1: Create the panel**

Create `src/renderer/components/AlignmentModelPanel.tsx` (mirror `LocalModelPanel.tsx` structure):

```typescript
import { useToast } from './Toast'
import { ALIGNMENT_MODEL } from '../../shared/alignment-model'
import { useAlignmentModelStatus } from '../hooks/useIPC'

function formatBytes(n: number | undefined): string {
  if (!n || n <= 0) return '-'
  const gb = n / (1024 * 1024 * 1024)
  if (gb >= 1) return `${gb.toFixed(2)} GB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

export default function AlignmentModelPanel() {
  const { toast } = useToast()
  const { status, download, cancel, delete: del } = useAlignmentModelStatus()
  const state = status.state
  const progress = Math.max(0, Math.min(100, status.progress ?? 0))

  const handleDownload = async () => {
    try {
      const s = await download()
      if (s.state === 'ready') toast(`${ALIGNMENT_MODEL.label} 下載完成`, 'success')
      else if (s.state === 'error') toast(`下載失敗：${s.error ?? ''}`, 'error')
    } catch (e) {
      toast(`下載失敗：${String(e)}`, 'error')
    }
  }

  const handleDelete = async () => {
    if (!confirm(`確定要刪除 ${ALIGNMENT_MODEL.label} 嗎？`)) return
    try {
      await del()
      toast('已刪除對齊模型', 'success')
    } catch (e) {
      toast(`刪除失敗：${String(e)}`, 'error')
    }
  }

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h4 className="font-bold text-slate-900">{ALIGNMENT_MODEL.label}</h4>
          <p className="text-xs text-slate-500 mt-0.5">
            wav2vec2-CTC（中文）· {ALIGNMENT_MODEL.sizeMB} MB · 用於檔案轉錄精準時間戳對齊
          </p>
        </div>
        <div className="shrink-0 flex items-center gap-2">
          {state === 'ready' && (
            <>
              <span className="bg-emerald-50 text-emerald-600 text-[10px] px-2 py-0.5 rounded-full font-bold tracking-wider border border-emerald-200">
                ✓ 已下載
              </span>
              <button onClick={handleDelete} className="px-3 py-1.5 text-xs font-bold rounded-lg border border-red-200 text-red-500 hover:bg-red-50 cursor-pointer">
                刪除
              </button>
            </>
          )}
          {state === 'not-downloaded' && (
            <button onClick={handleDownload} className="px-3 py-1.5 text-xs font-bold rounded-lg bg-primary text-white hover:bg-primary/90 cursor-pointer">
              下載
            </button>
          )}
          {state === 'downloading' && (
            <button onClick={cancel} className="px-3 py-1.5 text-xs font-bold rounded-lg border border-slate-300 text-slate-600 hover:bg-slate-50 cursor-pointer">
              取消
            </button>
          )}
          {state === 'error' && (
            <button onClick={handleDownload} className="px-3 py-1.5 text-xs font-bold rounded-lg bg-primary text-white hover:bg-primary/90 cursor-pointer">
              重試
            </button>
          )}
        </div>
      </div>

      {state === 'downloading' && (
        <div className="mt-3">
          <div className="h-1.5 bg-slate-100 rounded-full overflow-hidden">
            <div className="h-full bg-primary transition-all duration-200" style={{ width: `${progress}%` }} />
          </div>
          <div className="mt-1 flex justify-between text-xs text-slate-500">
            <span>{progress}%</span>
            <span>{formatBytes(status.bytesDownloaded)} / {formatBytes(status.totalBytes)}</span>
          </div>
        </div>
      )}

      {state === 'error' && status.error && (
        <p className="mt-2 text-xs text-red-500">{status.error}</p>
      )}
    </div>
  )
}
```

- [ ] **Step 2: Build**

```bash
npx tsc --noEmit
```

- [ ] **Step 3: Commit**

```bash
git add src/renderer/components/AlignmentModelPanel.tsx
git commit -m "feat(alignment): add AlignmentModelPanel UI component"
```

---

## Task 13: Restructure Settings 模型管理 tab + clean LLM 修正 tab

**Files:**
- Modify: `src/renderer/components/Settings.tsx`

- [ ] **Step 1: In the `tab === 'models'` block, add section headers and AlignmentModelPanel**

Find the `{tab === 'models' && (` block (around line 749). Wrap the existing whisper model card in a section header, and add two new sections after it:

```tsx
{tab === 'models' && (
  <div className="space-y-8">
    {/* Section 1: 語音辨識模型 (existing whisper, just headed) */}
    <section className="space-y-4">
      <h3 className="text-base font-extrabold text-slate-900">語音辨識模型</h3>
      <p className="text-xs text-slate-500">用於即時錄音轉文字與檔案轉錄。</p>
      {/* ...keep all existing whisper model rows here, unchanged... */}
    </section>

    {/* Section 2: LLM 修正模型 (moved from llm tab) */}
    <section className="space-y-4">
      <h3 className="text-base font-extrabold text-slate-900">LLM 修正模型</h3>
      <p className="text-xs text-slate-500">用於文字修正、加標點、移除贅字。</p>
      <LocalModelPanel />
    </section>

    {/* Section 3: 檔案轉錄模型 (NEW) */}
    <section className="space-y-4">
      <h3 className="text-base font-extrabold text-slate-900">檔案轉錄模型</h3>
      <p className="text-xs text-slate-500">為檔案轉錄提供精準時間戳對齊。</p>
      <AlignmentModelPanel />
    </section>
  </div>
)}
```

Add the imports at top:

```typescript
import LocalModelPanel from './LocalModelPanel'  // (likely already imported)
import AlignmentModelPanel from './AlignmentModelPanel'
```

- [ ] **Step 2: Remove `<LocalModelPanel />` from the LLM 修正 tab**

In the `tab === 'llm' &&` block (around line 526), find the line:

```tsx
<div className="mb-6">
  <LocalModelPanel />
</div>
```

Replace with a status hint that links to 模型管理:

```tsx
<div className="mb-6 flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4">
  <div className="flex items-center gap-2 min-w-0">
    <span className="material-symbols-outlined text-base text-slate-500 shrink-0">model_training</span>
    <p className="text-sm text-slate-700 truncate">
      本地 LLM 模型管理已移至「模型管理」分頁
    </p>
  </div>
  <button
    onClick={() => setTab('models')}
    className="shrink-0 px-3 py-1.5 text-xs font-bold rounded-lg border border-slate-300 text-slate-700 hover:bg-white cursor-pointer"
  >
    前往模型管理
  </button>
</div>
```

- [ ] **Step 3: Manual smoke check**

```bash
npm run dev
```

Open Settings → 模型管理: see three sections (語音辨識 / LLM 修正 / 檔案轉錄). Click 下載 on 檔案轉錄模型 (will fail because URL is placeholder — that's expected at this point; verify the UI flow + error toast).

Open Settings → LLM 修正: see status hint, click "前往模型管理" → switches tab.

- [ ] **Step 4: Commit**

```bash
git add src/renderer/components/Settings.tsx
git commit -m "feat(settings): consolidate model downloads into 模型管理 tab"
```

---

## Task 14: FileTranscribe — alignment status badge + blocked-start toast

**Files:**
- Modify: `src/renderer/components/FileTranscribe.tsx`

- [ ] **Step 1: Add pre-flight check in `start()`**

Find the `start = useCallback(async () => {` block. At the very top:

```typescript
const alignmentStatus = await window.api.getAlignmentModelStatus()
if (alignmentStatus.state !== 'ready') {
  toast({
    type: 'error',
    message: '請先到 [設定 → 模型管理 → 檔案轉錄模型] 下載精準時間戳模型',
    // If your toast supports an action, add a "前往設定" button that opens settings
  })
  return
}
```

(Adapt to your toast API; if it doesn't support actions, fall back to a plain message and a separate hint.)

- [ ] **Step 2: Add the badge in `ResultView`**

In `ResultView`, find the badge row near `<TimingBadge />`. Add:

```tsx
{record.alignmentStatus === 'partial' && (
  <span className="inline-flex items-center gap-1 text-[10px] font-bold text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-full">
    <span className="material-symbols-outlined text-xs">warning</span>
    部分時間戳精準對齊失敗
  </span>
)}
{(record.alignmentStatus === 'fallback' || record.alignmentStatus === undefined) && (
  <span className="inline-flex items-center gap-1 text-[10px] font-bold text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-full">
    <span className="material-symbols-outlined text-xs">warning</span>
    使用 Whisper 預估時間（未對齊）
  </span>
)}
```

For `alignmentStatus === 'aligned'` no badge is shown.

- [ ] **Step 3: Build + smoke test**

```bash
npx tsc --noEmit
npm run dev
```

Try transcribing a small file with model not downloaded → should see error toast and not start.

- [ ] **Step 4: Commit**

```bash
git add src/renderer/components/FileTranscribe.tsx
git commit -m "feat(alignment): block start when model missing + show status badge"
```

---

## Task 15: End-to-end smoke test on Mac with real model

**Files:** none (manual test)

This task is purely manual verification once the model URL is filled in.

- [ ] **Step 1: Update `src/shared/alignment-model.ts` with real URLs**

Replace the placeholder `<ACCOUNT>/<REPO>` URLs in `ALIGNMENT_MODEL` with the actual hosted INT8 ONNX from the prerequisite step.

```bash
git add src/shared/alignment-model.ts
git commit -m "chore: pin alignment model URLs to hosted INT8 ONNX"
```

- [ ] **Step 2: Download the model via Settings UI**

```bash
npm run dev
```

Settings → 模型管理 → 檔案轉錄模型 → 下載. Wait for ✓ 已下載 badge.

- [ ] **Step 3: Transcribe a known clip with leading silence**

Pick the file from the user's screenshot (`ep14__字幕用.mp4` or similar — one with leading silence/quiet section that produced `[00:00:00] [00:00:30] [00:01:00]` clusters before).

Verify:
- No timestamps land exactly on 30-second multiples (the old hallucination signature)
- Real speech timestamps land within ~50–100ms of audible onset (eyeball with the audio scrubber)
- 結果頁沒有 amber badge (alignmentStatus === 'aligned')

- [ ] **Step 4: Force a failure to verify graceful fallback**

Temporarily rename the model file to simulate ONNX session creation failure:

```bash
mv ~/Library/Application\ Support/VoiceTypeLocal/models/alignment/wav2vec2-zh-cn-int8.onnx{,.bak}
```

Start a transcription. Expected: blocked at start with toast (because `isDownloaded()` returns false — file is missing).

Restore:
```bash
mv ~/Library/Application\ Support/VoiceTypeLocal/models/alignment/wav2vec2-zh-cn-int8.onnx{.bak,}
```

To test the in-flight failure path, temporarily corrupt the file (truncate to 1MB) — `isDownloaded()` will pass the size check; ONNX session creation will throw → fallback path with `alignmentStatus = 'fallback'` and the amber badge.

- [ ] **Step 5: Commit any tweaks discovered during smoke test**

```bash
git add -A
git commit -m "fix(alignment): smoke-test fixes on Mac"
```

(Skip if no changes.)

---

## Task 16: Windows packaging verification

**Files:**
- Modify: `electron-builder.yml` (only if onnxruntime-node native dirs are missing from the include list)

This task confirms the same code base runs on Windows after Mac development.

- [ ] **Step 1: Inspect `electron-builder.yml` `files` / `asarUnpack` config**

```bash
cat electron-builder.yml
```

`onnxruntime-node` ships native `.node` bindings under `node_modules/onnxruntime-node/bin/napi-v3/`. Verify these are NOT excluded by `files` patterns and ARE in `asarUnpack` (native modules can't run from inside asar).

If missing, add:

```yaml
asarUnpack:
  - node_modules/onnxruntime-node/bin/**/*
```

- [ ] **Step 2: Build a Windows package from Mac**

```bash
npx electron-builder --win --x64 --publish=never
```

Expected: build completes; `.exe` installer produced under `dist/`.

- [ ] **Step 3: Test on Windows**

Copy the `.exe` to a Windows machine (per user note: they'll do this themselves). Install + run. Verify:
- App opens without `Cannot find module 'onnxruntime-node'` errors
- Settings → 模型管理 → 檔案轉錄模型 → Download succeeds
- Transcribe a small file → alignment runs, badge shows aligned

- [ ] **Step 4: Commit any electron-builder.yml tweak**

```bash
git add electron-builder.yml
git commit -m "build: ensure onnxruntime-node native bindings are unpacked from asar"
```

(Skip if no change was needed.)

---

## Plan Self-Review

**Spec coverage check** (against [docs/plans/2026-04-25-precise-timestamp-alignment-design.md](./2026-04-25-precise-timestamp-alignment-design.md)):

| Spec section | Implemented in |
|---|---|
| Goal: re-time segments via wav2vec2 | Tasks 3–7, 11 |
| Architecture: per-chunk alignment in pipeline | Task 11 |
| `forced-alignment.ts` (pure functions) | Tasks 3, 4, 5, 6, 7 |
| `forced-aligner.ts` (manager) | Task 8 |
| `FileTranscriptionRecord.alignmentStatus` | Tasks 2, 11 |
| Model choice (INT8, ~300MB) | Task 8 (`ALIGNMENT_MODEL` const) |
| Distribution: manual via Settings → 模型管理 | Tasks 9, 12, 13 |
| Failure handling: pre-flight + per-chunk fallback | Tasks 11, 14 |
| 模型管理 tab restructure (3 sections) | Task 13 |
| LLM 修正 tab cleanup | Task 13 |
| Result view badge | Task 14 |
| Cross-platform (Mac → Windows) | Task 16 |
| Tests for Viterbi + applyAlignmentToSegments | Tasks 3, 4, 7 |

No spec gaps identified.

**Placeholder scan**: The only deliberate "later" item is the model URL in Task 8, which Task 15 explicitly resolves. No "TBD" / "implement later" / "handle edge cases" hand-waves.

**Type consistency check**: `AlignmentSession`, `CharTimestamp`, `AlignmentModelStatus`, `AlignmentStatus` are defined once in Task 2/3/5/6 and reused consistently in Tasks 8, 9, 11, 12.

---

## Execution Handoff

Plan complete and saved to [docs/plans/2026-04-25-precise-timestamp-alignment-plan.md](./2026-04-25-precise-timestamp-alignment-plan.md). Two execution options:

**1. Subagent-Driven (recommended)** — Dispatch a fresh subagent per task, review between tasks, fast iteration.

**2. Inline Execution** — Execute tasks in this session using `superpowers:executing-plans`, batch execution with checkpoints.

Which approach?
