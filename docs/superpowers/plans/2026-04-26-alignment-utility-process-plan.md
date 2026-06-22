# Alignment in a Utility Process — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move wav2vec2 ONNX inference out of the Electron main process into a lazily-spawned `utilityProcess`, and harden `groupSegmentsForAlignment` so a single oversized Whisper segment is never sent to the worker. A worker crash (OOM / SIGTRAP) must no longer kill the app.

**Architecture:** `ForcedAlignerManager` keeps its public surface but internally forks `out/main/alignment-worker.cjs` on the first align call, queues per-call promises in `pendingCalls<id>`, and on worker `exit` rejects them and drops the handle so the next call respawns. The worker lazy-loads the ONNX session on its first `align` message; session-load failure is fatal and triggers `process.exit(1)`. A new `kind:'skip'` window in the windower keeps Whisper's original timestamps for any single segment longer than `maxWindowMs`.

**Tech Stack:** Electron 40 `utilityProcess`, electron-vite multi-entry build, onnxruntime-node, vitest.

**Source spec:** [docs/superpowers/specs/2026-04-26-alignment-utility-process-design.md](../specs/2026-04-26-alignment-utility-process-design.md)

---

## Sequence rationale

The first three tasks deliberately verify the three risks in the spec **before** any production code depends on them:

1. **Task 1** wires the build pipeline and produces `alignment-worker.cjs`.
2. **Task 2** runs a throwaway smoke (Risk #1: ORT init in utilityProcess + Risk #3: Float32Array structured clone). The temporary main-process trigger is committed with a `TEMP` marker and removed in Task 4.
3. **Task 3+** evolve the worker into the real IPC handler and rewrite the manager.

Risk #2 (asarUnpack) and Risk #4 prod (ASAR fork path) are verified together in Task 7 (packaging).

---

## Task 1: Add second main entry to the Vite build

**Files:**
- Modify: [electron.vite.config.ts](../../../electron.vite.config.ts)
- Create: `src/main/transcription/alignment-worker.ts`

- [ ] **Step 1: Edit electron.vite.config.ts to add a second main entry**

Replace the `main:` block (lines 6-15) with:

```ts
  main: {
    build: {
      rollupOptions: {
        input: {
          index: resolve('src/main/index.ts'),
          'alignment-worker': resolve('src/main/transcription/alignment-worker.ts'),
        },
        output: {
          format: 'cjs',
          entryFileNames: '[name].cjs'
        }
      }
    }
  },
```

- [ ] **Step 2: Create a stub worker so the build has something to compile**

Create `src/main/transcription/alignment-worker.ts`:

```ts
// Bootstrap stub — replaced in Task 2 with real ORT init.
console.log('[align-worker] booted, args=', process.argv.slice(2))
process.exit(0)
```

- [ ] **Step 3: Build and verify the entry compiled**

Run: `npm run build`
Expected: build succeeds. Verify both files exist:

```bash
ls -lh out/main/index.cjs out/main/alignment-worker.cjs
```

Both should be present.

- [ ] **Step 4: Commit**

```bash
git add electron.vite.config.ts src/main/transcription/alignment-worker.ts
git commit -m "build(alignment): add alignment-worker entry to vite main bundle"
```

---

## Task 2: Risk #1 + Risk #3 smoke verification

**Goal:** Prove (a) `onnxruntime-node` can `dlopen` and `InferenceSession.create()` succeeds inside `utilityProcess`, and (b) `Float32Array` survives `postMessage` structured clone. Throwaway code; the temp trigger is removed in Task 4.

**Files:**
- Modify: `src/main/transcription/alignment-worker.ts`
- Modify: `src/main/index.ts:215` (insert smoke trigger inside `app.whenReady().then(...)`)

- [ ] **Step 1: Replace the worker stub with a smoke handler**

Overwrite `src/main/transcription/alignment-worker.ts` with:

```ts
// SMOKE — replaced in Task 3 by the real IPC handler.
import * as ort from 'onnxruntime-node'

const [modelPath] = process.argv.slice(2)

interface ParentPortLike {
  postMessage(msg: unknown): void
  on(event: 'message', listener: (msg: unknown) => void): void
}
const parentPort = (process as unknown as { parentPort: ParentPortLike }).parentPort

async function main(): Promise<void> {
  const t0 = Date.now()
  const session = await ort.InferenceSession.create(modelPath, {
    executionProviders: ['cpu'],
    graphOptimizationLevel: 'all',
    enableCpuMemArena: false,
    enableMemPattern: false,
  })
  const loadMs = Date.now() - t0
  console.log('[align-worker] session loaded', {
    loadMs,
    inputs: session.inputNames,
    outputs: session.outputNames,
  })

  parentPort.on('message', (msg) => {
    // Expect a Float32Array directly, or a {samples: Float32Array}
    const samples = msg instanceof Float32Array
      ? msg
      : (msg as { samples?: Float32Array })?.samples
    parentPort.postMessage({
      isFloat32: samples instanceof Float32Array,
      length: samples?.length ?? -1,
      first: samples?.[0] ?? null,
    })
    setTimeout(() => process.exit(0), 50)
  })

  parentPort.postMessage({ ready: true, loadMs })
}

main().catch((err) => {
  console.error('[align-worker] fatal', err)
  process.exit(1)
})
```

- [ ] **Step 2: Add a TEMP smoke trigger in main**

In [src/main/index.ts](../../../src/main/index.ts), insert immediately inside `app.whenReady().then(() => {` (after line 215, before `Menu.setApplicationMenu(null)`):

```ts
  // TEMP: alignment-worker smoke (Risk #1 + #3). Removed in plan Task 4.
  if (process.env.ALIGNMENT_WORKER_SMOKE === '1') {
    const { utilityProcess } = electronModule as typeof import('electron')
    const path = require('path') as typeof import('path')
    const modelPath = require('path').join(
      app.getPath('userData'),
      'models',
      'alignment',
      'wav2vec2-zh-cn-int8.onnx',
    )
    console.log('[smoke] forking worker, model=', modelPath)
    const child = utilityProcess.fork(
      path.join(__dirname, 'alignment-worker.cjs'),
      [modelPath],
      { stdio: 'inherit' },
    )
    child.on('message', (msg) => {
      console.log('[smoke] worker →', msg)
      if ((msg as { ready?: boolean })?.ready) {
        const arr = new Float32Array(1024)
        for (let i = 0; i < arr.length; i++) arr[i] = i / 1024
        child.postMessage(arr)
      }
    })
    child.on('exit', (code) => {
      console.log('[smoke] worker exit code=', code)
    })
  }
```

- [ ] **Step 3: Verify the alignment model is downloaded**

If you have not run alignment before, the model file won't exist. Either:
- Open the app, go to model settings, click Download for the alignment model and wait, OR
- `ls ~/Library/Application\ Support/voicetypelocal/models/alignment/` (macOS) and check `wav2vec2-zh-cn-int8.onnx` is ~342 MB.

- [ ] **Step 4: Run dev with smoke flag and observe**

Run: `ALIGNMENT_WORKER_SMOKE=1 npm run dev`

Expected console output (in order):

```
[smoke] forking worker, model= /…/wav2vec2-zh-cn-int8.onnx
[align-worker] booted, args= [ '/…/wav2vec2-zh-cn-int8.onnx' ]
[align-worker] session loaded { loadMs: <1000-5000>, inputs: [...], outputs: [...] }
[smoke] worker → { ready: true, loadMs: ... }
[smoke] worker → { isFloat32: true, length: 1024, first: 0 }
[smoke] worker exit code= 0
```

**Pass criteria:**
- `isFloat32: true` (Risk #3 cleared — TypedArray survives clone)
- exit code `0` (Risk #1 cleared — ORT init works in utilityProcess)
- main app does NOT crash; the dev window opens normally afterward.

If `isFloat32: false` or worker crashes: STOP. The architecture assumption is broken and the spec needs revision before continuing.

- [ ] **Step 5: Commit**

```bash
git add src/main/transcription/alignment-worker.ts src/main/index.ts
git commit -m "feat(alignment): smoke verification for utilityProcess + ORT + Float32Array IPC"
```

---

## Task 3: Real alignment-worker.ts (production IPC handler)

**Files:**
- Modify: `src/main/transcription/alignment-worker.ts` (full rewrite)

**IPC contract (matches spec):**

```ts
// main → worker
{ id: number; type: 'align'; samples: Float32Array; text: string }

// worker → main
{ id: number; ok: true;  result: CharTimestamp[] }
{ id: number; ok: false; error: string }
```

- [ ] **Step 1: Replace the smoke worker with the real handler**

Overwrite `src/main/transcription/alignment-worker.ts` with:

```ts
import {
  forcedAlignSamples,
  loadAlignmentSession,
  type AlignmentSession,
  type CharTimestamp,
} from './forced-alignment'

const [modelPath, vocabPath] = process.argv.slice(2)

if (!modelPath || !vocabPath) {
  console.error('[align-worker] missing modelPath/vocabPath in argv')
  process.exit(1)
}

interface ParentPortLike {
  postMessage(msg: unknown): void
  on(event: 'message', listener: (event: unknown) => void): void
}
const parentPort = (process as unknown as { parentPort: ParentPortLike }).parentPort

interface AlignRequest {
  id: number
  type: 'align'
  samples: Float32Array
  text: string
}

type AlignResponse =
  | { id: number; ok: true; result: CharTimestamp[] }
  | { id: number; ok: false; error: string }

let session: AlignmentSession | null = null

async function ensureSession(): Promise<AlignmentSession> {
  if (session) return session
  session = await loadAlignmentSession(modelPath, vocabPath)
  return session
}

// Electron utilityProcess parentPort delivers a MessageEvent-like wrapper
// `{ data, ports }` to this listener. The actual payload sent by main is at
// `event.data`. (See spec §IPC protocol "Direction asymmetry".)
parentPort.on('message', (rawEvent) => {
  const event = rawEvent as { data?: unknown }
  const msg = (event && 'data' in event ? event.data : rawEvent) as AlignRequest
  if (!msg || msg.type !== 'align' || typeof msg.id !== 'number') {
    return
  }
  void handleAlign(msg)
})

async function handleAlign(req: AlignRequest): Promise<void> {
  let s: AlignmentSession
  try {
    s = await ensureSession()
  } catch (error) {
    // Session-load failure is fatal: post an error for THIS call, then exit
    // so main respawns rather than letting us serve an endless stream of
    // failures from a half-dead worker.
    const errMsg = error instanceof Error ? error.message : String(error)
    const response: AlignResponse = { id: req.id, ok: false, error: `session load failed: ${errMsg}` }
    parentPort.postMessage(response)
    setTimeout(() => process.exit(1), 25)
    return
  }
  try {
    const result = await forcedAlignSamples(req.samples, req.text, s)
    const response: AlignResponse = { id: req.id, ok: true, result }
    parentPort.postMessage(response)
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : String(error)
    const response: AlignResponse = { id: req.id, ok: false, error: errMsg }
    parentPort.postMessage(response)
  }
}
```

- [ ] **Step 2: Build and confirm the worker still compiles**

Run: `npm run build`
Expected: build succeeds with no TS errors.

- [ ] **Step 3: Commit**

```bash
git add src/main/transcription/alignment-worker.ts
git commit -m "feat(alignment): IPC handler for align messages in utility-process worker"
```

---

## Task 4: Rewrite ForcedAlignerManager internals (manager owns the worker)

**Files:**
- Modify: `src/main/transcription/forced-aligner.ts` (full internal rewrite, public surface preserved)
- Modify: `src/main/index.ts` (remove the TEMP smoke trigger from Task 2)

- [ ] **Step 1: Rewrite forced-aligner.ts**

Overwrite [src/main/transcription/forced-aligner.ts](../../../src/main/transcription/forced-aligner.ts) with:

```ts
import { app, utilityProcess } from 'electron'
import type { UtilityProcess } from 'electron'
import { createWriteStream, existsSync, mkdirSync, renameSync, statSync, unlinkSync } from 'fs'
import { join } from 'path'
import { Readable, Transform } from 'stream'
import { pipeline } from 'stream/promises'
import { ALIGNMENT_MODEL } from '../../shared/alignment-model'
import type { AlignmentModelStatus } from '../../shared/types'
import { wavBufferToFloat32, type CharTimestamp } from './forced-alignment'
import { fileTranscribeLog } from './transcribe-log'

const ALIGN_CALL_TIMEOUT_MS = 30_000

interface AlignRequest {
  id: number
  type: 'align'
  samples: Float32Array
  text: string
}

type AlignResponse =
  | { id: number; ok: true; result: CharTimestamp[] }
  | { id: number; ok: false; error: string }

interface PendingCall {
  resolve: (value: CharTimestamp[]) => void
  reject: (reason: Error) => void
  timer: NodeJS.Timeout
}

/**
 * Manages the lifecycle of the wav2vec2 alignment ONNX model:
 * download / cancel / delete + lazy worker process for inference.
 *
 * Inference runs in a utility process so that an ORT crash (OOM, SIGTRAP)
 * cannot kill the main app. The worker is forked on the first align call
 * and respawned automatically on the next call after any unexpected exit.
 */
export class ForcedAlignerManager {
  private downloadAbort: AbortController | null = null
  private currentStatus: AlignmentModelStatus = { state: 'not-downloaded' }

  private worker: UtilityProcess | null = null
  private pendingCalls: Map<number, PendingCall> = new Map()
  private nextId = 1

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
    if (!existsSync(this.modelPath()) || !existsSync(this.vocabPath())) return false
    try {
      return statSync(this.modelPath()).size > 1_000_000
    } catch {
      return false
    }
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
      await this.downloadFile(ALIGNMENT_MODEL.vocabUrl, this.vocabPath(), signal)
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
    try {
      await pipeline(
        Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]),
        tap,
        createWriteStream(tempPath)
      )
      if (existsSync(destination)) unlinkSync(destination)
      renameSync(tempPath, destination)
    } catch (error) {
      try {
        if (existsSync(tempPath)) unlinkSync(tempPath)
      } catch { /* ignore */ }
      throw error
    }
  }

  delete(): void {
    this.killWorker('model deleted')
    for (const p of [this.modelPath(), this.vocabPath()]) {
      try { unlinkSync(p) } catch { /* ignore */ }
    }
    this.currentStatus = { state: 'not-downloaded' }
  }

  async forcedAlign(wavBuffer: Buffer, text: string): Promise<CharTimestamp[]> {
    if (text.length === 0) return []
    const samples = wavBufferToFloat32(wavBuffer)
    return this.forcedAlignSamples(samples, text)
  }

  async forcedAlignSamples(samples: Float32Array, text: string): Promise<CharTimestamp[]> {
    if (text.length === 0) return []
    if (!this.isDownloaded()) {
      throw new Error('alignment model not downloaded')
    }
    await this.ensureWorker()
    const id = this.nextId++
    const worker = this.worker
    if (!worker) {
      throw new Error('alignment worker unavailable')
    }
    return new Promise<CharTimestamp[]>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pendingCalls.delete(id)) {
          reject(new Error(`alignment timed out after ${ALIGN_CALL_TIMEOUT_MS}ms`))
        }
      }, ALIGN_CALL_TIMEOUT_MS)
      this.pendingCalls.set(id, { resolve, reject, timer })
      const req: AlignRequest = { id, type: 'align', samples, text }
      worker.postMessage(req)
    })
  }

  private async ensureWorker(): Promise<void> {
    if (this.worker) return
    const workerPath = join(__dirname, 'alignment-worker.cjs')
    fileTranscribeLog('aligner.worker.fork', {
      workerPath,
      modelPath: this.modelPath(),
      vocabPath: this.vocabPath(),
    })
    const child = utilityProcess.fork(
      workerPath,
      [this.modelPath(), this.vocabPath()],
      { stdio: 'inherit' },
    )
    this.worker = child

    child.on('message', (raw: unknown) => {
      const msg = raw as AlignResponse
      if (!msg || typeof (msg as { id?: number }).id !== 'number') return
      const pending = this.pendingCalls.get(msg.id)
      if (!pending) return
      this.pendingCalls.delete(msg.id)
      clearTimeout(pending.timer)
      if (msg.ok) {
        pending.resolve(msg.result)
      } else {
        pending.reject(new Error(msg.error))
      }
    })

    child.on('exit', (code) => {
      fileTranscribeLog('aligner.worker.exit', {
        code,
        pendingCount: this.pendingCalls.size,
      })
      const err = new Error(`alignment worker exited (code=${code})`)
      for (const pending of this.pendingCalls.values()) {
        clearTimeout(pending.timer)
        pending.reject(err)
      }
      this.pendingCalls.clear()
      this.worker = null
    })
  }

  private killWorker(reason: string): void {
    if (!this.worker) return
    fileTranscribeLog('aligner.worker.kill', { reason })
    try {
      this.worker.kill()
    } catch { /* ignore */ }
    // exit handler will clear pendingCalls + null out worker
  }
}
```

- [ ] **Step 2: Remove the TEMP smoke trigger from Task 2**

Open [src/main/index.ts](../../../src/main/index.ts), find the block that starts with `// TEMP: alignment-worker smoke (Risk #1 + #3)` and ends at the closing `}` of the `if (process.env.ALIGNMENT_WORKER_SMOKE === '1') { ... }`. Delete the entire block.

- [ ] **Step 3: Build to verify type and import correctness**

Run: `npm run build`
Expected: success. Common failures to fix in this step:
- "Cannot find name 'utilityProcess'" — verify the import line at top of forced-aligner.ts.
- "Property 'session' does not exist" — should not occur; the `session` field was removed deliberately.
- Any other TS error — fix it before committing.

- [ ] **Step 4: Run existing tests to ensure pure helpers untouched**

Run: `npm test -- forced-alignment`
Expected: `forced-alignment-apply`, `forced-alignment-audio-prep`, `forced-alignment-viterbi` all pass. (No grouping test yet — added in Task 5.)

- [ ] **Step 5: Manual dev smoke**

Run: `npm run dev`. Open the app and run a transcription on any short audio file with alignment enabled (alignment model downloaded). Watch the dev console for:

```
aligner.worker.fork {...}
alignment.window.infer.start ...
alignment.window.infer.done ...
alignment.chunk.done ...
```

If a worker `exit` line appears unexpectedly, investigate before continuing.

- [ ] **Step 6: Commit**

```bash
git add src/main/transcription/forced-aligner.ts src/main/index.ts
git commit -m "feat(alignment): run ONNX inference in a utility process with auto-respawn"
```

---

## Task 5: Windower change — emit `kind:'skip'` for oversized segments (TDD)

**Files:**
- Modify: `src/main/transcription/forced-alignment.ts:297-327` (signature + return type)
- Create: `tests/main/forced-alignment-grouping.test.ts`

- [ ] **Step 1: Write the failing tests**

Create `tests/main/forced-alignment-grouping.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { groupSegmentsForAlignment } from '../../src/main/transcription/forced-alignment'
import type { TranscriptSegment } from '../../src/shared/types'

const seg = (startMs: number, endMs: number, text = 'x'): TranscriptSegment =>
  ({ startMs, endMs, text })

describe('groupSegmentsForAlignment', () => {
  it('returns empty array for empty input', () => {
    expect(groupSegmentsForAlignment([], 30_000)).toEqual([])
  })

  it('groups multiple small segments into a single align window', () => {
    const segs = [seg(0, 1000), seg(1000, 2500), seg(2500, 4000)]
    const windows = groupSegmentsForAlignment(segs, 30_000)
    expect(windows).toHaveLength(1)
    expect(windows[0]).toEqual({
      kind: 'align',
      startMs: 0,
      endMs: 4000,
      segments: segs,
    })
  })

  it('splits across multiple align windows at the cap boundary', () => {
    // Cap = 10s. Segs = [0-4s, 4-8s, 8-12s, 12-16s].
    // Adding segs[2] (ends at 12000ms) to window starting at 0 would make
    // span = 12000 > 10000, so close window after segs[0..1] and start new.
    const segs = [seg(0, 4000), seg(4000, 8000), seg(8000, 12000), seg(12000, 16000)]
    const windows = groupSegmentsForAlignment(segs, 10_000)
    expect(windows).toHaveLength(2)
    expect(windows[0]).toMatchObject({ kind: 'align', startMs: 0, endMs: 8000 })
    expect(windows[0].segments).toHaveLength(2)
    expect(windows[1]).toMatchObject({ kind: 'align', startMs: 8000, endMs: 16000 })
    expect(windows[1].segments).toHaveLength(2)
  })

  it('emits a kind:skip window when a single segment exceeds maxWindowMs', () => {
    // Single 131s segment with cap 30s → must be a skip window.
    const huge = seg(0, 131_000, '準備進入臺鐵喵務處')
    const windows = groupSegmentsForAlignment([huge], 30_000)
    expect(windows).toHaveLength(1)
    expect(windows[0]).toEqual({ kind: 'skip', segments: [huge] })
  })

  it('places a skip window between two align windows', () => {
    const before = seg(0, 5_000)
    const huge = seg(5_000, 60_000)         // 55s span > 30s cap
    const after = seg(60_000, 64_000)
    const windows = groupSegmentsForAlignment([before, huge, after], 30_000)
    expect(windows).toHaveLength(3)
    expect(windows[0]).toMatchObject({ kind: 'align', startMs: 0, endMs: 5_000 })
    expect(windows[0].segments).toEqual([before])
    expect(windows[1]).toEqual({ kind: 'skip', segments: [huge] })
    expect(windows[2]).toMatchObject({ kind: 'align', startMs: 60_000, endMs: 64_000 })
    expect(windows[2].segments).toEqual([after])
  })

  it('emits skip windows back-to-back when consecutive segments are oversized', () => {
    const a = seg(0, 50_000)
    const b = seg(50_000, 100_000)
    const windows = groupSegmentsForAlignment([a, b], 30_000)
    expect(windows).toHaveLength(2)
    expect(windows[0]).toEqual({ kind: 'skip', segments: [a] })
    expect(windows[1]).toEqual({ kind: 'skip', segments: [b] })
  })
})
```

- [ ] **Step 2: Run the tests to confirm they fail**

Run: `npm test -- forced-alignment-grouping`
Expected: tests fail. The current return type is `Array<{startMs, endMs, segments}>` (no `kind`), so most assertions will fail to match.

- [ ] **Step 3: Update `groupSegmentsForAlignment` in forced-alignment.ts**

Replace [src/main/transcription/forced-alignment.ts:297-327](../../../src/main/transcription/forced-alignment.ts#L297-L327) with:

```ts
export type AlignmentWindow =
  | { kind: 'align'; startMs: number; endMs: number; segments: TranscriptSegment[] }
  | { kind: 'skip'; segments: TranscriptSegment[] }

/**
 * Group whisper segments into windows of at most `maxWindowMs` audio span.
 * Greedy: a window ends when adding the next segment would exceed the limit.
 *
 * Single segments longer than `maxWindowMs` are emitted alone as `kind:'skip'`
 * windows — they keep Whisper's original timestamps and never reach wav2vec2,
 * which would OOM on tensors that long (attention is O(T²)).
 */
export function groupSegmentsForAlignment(
  segments: TranscriptSegment[],
  maxWindowMs: number
): AlignmentWindow[] {
  const windows: AlignmentWindow[] = []
  if (segments.length === 0) return windows

  let currentStart = segments[0].startMs
  let currentSegs: TranscriptSegment[] = []

  const flushAlign = () => {
    if (currentSegs.length === 0) return
    windows.push({
      kind: 'align',
      startMs: currentStart,
      endMs: currentSegs[currentSegs.length - 1].endMs,
      segments: currentSegs,
    })
    currentSegs = []
  }

  for (const seg of segments) {
    const segSpan = seg.endMs - seg.startMs
    if (segSpan > maxWindowMs) {
      // Oversized single segment → flush any in-progress align, then emit skip alone.
      flushAlign()
      windows.push({ kind: 'skip', segments: [seg] })
      currentStart = seg.endMs   // any future segment starts a fresh align window
      continue
    }
    if (currentSegs.length > 0 && (seg.endMs - currentStart) > maxWindowMs) {
      flushAlign()
      currentStart = seg.startMs
    }
    if (currentSegs.length === 0) currentStart = seg.startMs
    currentSegs.push(seg)
  }
  flushAlign()
  return windows
}
```

- [ ] **Step 4: Run the new tests**

Run: `npm test -- forced-alignment-grouping`
Expected: all 6 tests pass.

- [ ] **Step 5: Run full alignment suite to confirm no regressions**

Run: `npm test -- forced-alignment`
Expected: every alignment test passes (apply, audio-prep, viterbi, grouping).

- [ ] **Step 6: Build to confirm no TS errors at the call site**

Run: `npm run build`
Expected: this step **will fail** if file-transcription.ts hasn't been updated for the new union type. That is intentional — Task 6 fixes it. If the build fails at `file-transcription.ts:617-658` complaining about `window.startMs`/`window.endMs` not existing on the `kind:'skip'` branch, that's the expected error.

- [ ] **Step 7: Commit**

```bash
git add src/main/transcription/forced-alignment.ts tests/main/forced-alignment-grouping.test.ts
git commit -m "feat(alignment): emit kind:'skip' windows for oversized segments"
```

---

## Task 6: Wire `kind:'skip'` into file-transcription.ts

**Files:**
- Modify: `src/main/transcription/file-transcription.ts:617-658`

- [ ] **Step 1: Update the window loop**

Replace the body of the `for (let w = 0; w < windows.length; w++) { ... }` loop at [src/main/transcription/file-transcription.ts:617-659](../../../src/main/transcription/file-transcription.ts#L617-L659) with:

```ts
            for (let w = 0; w < windows.length; w++) {
              const window = windows[w]

              if (window.kind === 'skip') {
                fileTranscribeLog('alignment.window.skip', {
                  jobId,
                  chunk: i + 1,
                  window: w + 1,
                  reason: 'segment exceeds maxWindowMs',
                  segmentCount: window.segments.length,
                  segmentSpanMs: window.segments[0].endMs - window.segments[0].startMs,
                  textPreview: window.segments[0].text.slice(0, 30),
                })
                realigned.push(...window.segments)
                continue
              }

              const startSample = Math.max(0, Math.round(window.startMs / 1000 * ALIGNMENT_SAMPLE_RATE))
              const endSample = Math.min(samples.length, Math.round(window.endMs / 1000 * ALIGNMENT_SAMPLE_RATE))
              const slice = samples.subarray(startSample, endSample)
              const text = window.segments.map(s => s.text).join('')

              fileTranscribeLog('alignment.window.infer.start', {
                jobId,
                chunk: i + 1,
                window: w + 1,
                of: windows.length,
                windowMs: { start: window.startMs, end: window.endMs },
                samples: slice.length,
                segmentCount: window.segments.length,
                charCount: Array.from(text).length,
                textPreview: text.slice(0, 30),
                mem: memSnapshotMB(),
              })
              const winStart = Date.now()

              const charTimes = await this.forcedAligner.forcedAlignSamples(slice, text)

              fileTranscribeLog('alignment.window.infer.done', {
                jobId,
                chunk: i + 1,
                window: w + 1,
                inferMs: Date.now() - winStart,
                charsAligned: charTimes.length,
                mem: memSnapshotMB(),
              })

              const shifted = charTimes.map(ct => ({
                char: ct.char,
                startMs: ct.startMs + window.startMs,
                endMs: ct.endMs + window.startMs,
              }))
              realigned.push(...applyAlignmentToSegments(window.segments, shifted))
            }
```

- [ ] **Step 2: Build to confirm type-check passes**

Run: `npm run build`
Expected: success. The discriminated union narrows correctly inside the `if (window.kind === 'skip')` branch and the post-`continue` code only sees `kind: 'align'`.

- [ ] **Step 3: Run all tests**

Run: `npm test`
Expected: full suite passes.

- [ ] **Step 4: Commit**

```bash
git add src/main/transcription/file-transcription.ts
git commit -m "feat(alignment): handle kind:'skip' windows in chunk alignment loop"
```

---

## Task 7: Production packaging — asarUnpack + ASAR fork verification (Risk #2 + #4 prod)

**Files:**
- Modify: [electron-builder.yml:23-27](../../../electron-builder.yml#L23-L27)

- [ ] **Step 1: Add onnxruntime-node to asarUnpack**

Edit `electron-builder.yml`. Replace the `asarUnpack:` block with:

```yaml
asarUnpack:
  - node_modules/node-llama-cpp/**
  - node_modules/@node-llama-cpp/**
  - node_modules/whisper-node/**
  - node_modules/ffmpeg-static/**
  - node_modules/onnxruntime-node/**
```

- [ ] **Step 2: Build a packaged version**

Run: `npm run build && npx electron-builder --mac --dir`
(Use `--win --dir` on Windows; `--dir` skips dmg/nsis to save time.)

Expected: build succeeds, output under `dist/mac-arm64/VoiceTypeLocal.app/` (or platform equivalent).

- [ ] **Step 3: Verify onnxruntime-node is unpacked**

```bash
ls dist/mac-arm64/VoiceTypeLocal.app/Contents/Resources/app.asar.unpacked/node_modules/onnxruntime-node/
```

Expected: directory exists and contains the `bin/` folder with the `.node` binary.

- [ ] **Step 4: Verify the worker.cjs is inside ASAR**

```bash
npx asar list dist/mac-arm64/VoiceTypeLocal.app/Contents/Resources/app.asar | grep alignment-worker
```

Expected: prints `out/main/alignment-worker.cjs`.

- [ ] **Step 5: Smoke-run the packaged app for alignment**

Open the packaged app from `dist/mac-arm64/VoiceTypeLocal.app`. Transcribe a short audio file with alignment enabled. Watch the app's user-data log:

```bash
tail -f "$HOME/Library/Application Support/voicetypelocal/logs/file-transcribe.log"
```

(Adjust path for non-mac.)

Expected: log shows `aligner.worker.fork` then `alignment.window.infer.start`/`done`, no `aligner.worker.exit` with non-zero code.

If the worker fails to fork from inside ASAR, the failure mode is usually a synchronous "ENOENT … alignment-worker.cjs" or a silent missing-binary error. Diagnose:
- Ensure `out/main/alignment-worker.cjs` is in the ASAR (Step 4 confirms).
- Ensure the ORT `.node` binary is unpacked (Step 3 confirms).
- If ASAR fork is genuinely broken on this Electron version, fall back to copying `alignment-worker.cjs` into `app.asar.unpacked` via `extraResources` or an `asarUnpack` glob.

- [ ] **Step 6: Commit**

```bash
git add electron-builder.yml
git commit -m "build(alignment): unpack onnxruntime-node binary for prod fork"
```

---

## Task 8: End-to-end verification with the 131 s segment

**Goal:** Confirm the original crash repro no longer crashes the app.

- [ ] **Step 1: Identify or recreate the input file**

The crash log referenced a file containing the segment "準備進入臺鐵喵務處" with a 131 s span. If that exact file is on disk, use it. Otherwise pick any file long enough to produce at least one ≥30 s segment (long stretches of silence followed by a short utterance reliably trigger this in Whisper).

- [ ] **Step 2: Transcribe in dev with alignment enabled**

Run: `npm run dev`. Confirm alignment model is downloaded. Run file transcription on the test file.

- [ ] **Step 3: Inspect logs**

Find `~/Library/Application Support/voicetypelocal/logs/file-transcribe.log` (mac) and check for the chunk containing the long segment:

```
grep -E "alignment\.(window\.skip|chunk\.fallback|window\.infer)" file-transcribe.log
```

**Pass criteria:**
- At least one `alignment.window.skip` line appears with `segmentSpanMs > 30000`.
- The app does NOT crash (no SIGTRAP / `bad_alloc` in the logs).
- Other windows in the same chunk align normally (`alignment.window.infer.done`).
- `alignmentStatus` in the final transcription record is `aligned` or `partial`, not `fallback`.

- [ ] **Step 4: Crash-recovery sub-test (optional but recommended)**

Temporarily change `ALIGNMENT_WINDOW_MS` (find it in `file-transcription.ts`) to a value that exceeds wav2vec2's safe limit (e.g., 90_000) AND comment out the `if (segSpan > maxWindowMs)` short-circuit in `groupSegmentsForAlignment`. Run a transcription on a file with long segments — the worker should crash, you should see:

```
aligner.worker.exit { code: <nonzero>, ... }
alignment.chunk.fallback { ... error: "alignment worker exited" ... }
```

Then the next chunk should re-fork (`aligner.worker.fork` again). The Electron main process must NOT die. Restore the temporary changes.

- [ ] **Step 5: No commit (verification only)**

This task changes nothing; it verifies the implementation. If any pass-criterion fails, file an issue against the previous task and iterate.

---

## Self-review notes (recorded by plan author)

**Spec coverage:**
- Goal #1 (no main-process crash) — Task 4 (manager exit handler) + Task 8 (verify).
- Goal #2 (auto-respawn) — Task 4, exit handler nulls worker; covered by Task 8 sub-test.
- Goal #3 (public surface unchanged) — Task 4 keeps every method in the spec's public API list and removes only the unused `getOrCreateSession` (verified zero external callers via grep before plan-write: only `ipc.ts` calls status/download/cancel/delete; `file-transcription.ts` calls `isDownloaded` + `forcedAlignSamples`).
- Goal #4 (lazy startup) — Task 4 `ensureWorker` only forks on first align call.
- Risk #1 — Task 2.
- Risk #2 — Task 7 Step 1+3.
- Risk #3 — Task 2 (TypedArray echo).
- Risk #4 dev — Task 2; prod — Task 7 Step 4-5.
- Worker session-load failure → exit(1) — Task 3 `handleAlign`.
- `kind:'skip'` windower — Task 5 (TDD with 6 cases) + Task 6 wiring.
- 30 s per-call timeout — Task 4 `forcedAlignSamples`.
- File transcription log additions — Task 6 Step 1 (`alignment.window.skip`).

**Type consistency:**
- `AlignRequest` / `AlignResponse` shapes match across worker (Task 3) and manager (Task 4).
- `AlignmentWindow` union exported from `forced-alignment.ts` (Task 5) and consumed in `file-transcription.ts` (Task 6).
- `ensureWorker` (private) replaces `getOrCreateSession` — confirmed no other callers.

**No deferred work hidden in the plan.** Items the spec defers (circuit breaker, parallel windows, renderer UI) are explicitly out of scope.
