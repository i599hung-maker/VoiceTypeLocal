# Alignment in a Utility Process — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move wav2vec2 ONNX inference into a utilityProcess so allocator faults stop crashing the Electron main process, and harden the windower so the worker never receives a tensor longer than the cap.

**Architecture:** `ForcedAlignerManager` in main becomes a thin IPC client; a new `alignment-worker.ts` runs onnxruntime-node in a forked utility process with lazy session loading and auto-respawn on crash. `groupSegmentsForAlignment` is upgraded to emit a `{kind:'skip'}` window when a single segment's audio span exceeds the cap.

**Tech Stack:** Electron 40 (`utilityProcess`), onnxruntime-node 1.24.3, electron-vite (multi-entry main bundle), vitest, electron-builder.

**Spec:** [docs/superpowers/specs/2026-04-26-alignment-utility-process-design.md](../superpowers/specs/2026-04-26-alignment-utility-process-design.md)

---

## Task ordering rationale

The plan front-loads the two highest-risk verifications (utilityProcess + native module loadability, asarUnpack) before investing in IPC and integration. If either smoke fails, we discover that with ~30 minutes of code committed rather than after the manager rewrite.

```
Task 1 (smoke: fork + onnx load)        ← if this fails, design needs revisit
Task 2 (asarUnpack + prod pack verify)  ← if this fails, packaging needs revisit
Task 3 (windower TDD: skip windows)     ← pure-function, isolated
Task 4 (call-site update for skip)      ← finishes fix A
Task 5 (real worker logic + IPC handler) ← worker side of fix B
Task 6 (manager rewrite as IPC client)  ← main side of fix B
Task 7 (manual E2E + cleanup)           ← verification
```

---

## File map

| File | Action | Responsibility |
|---|---|---|
| `src/main/transcription/alignment-worker.ts` | create | utilityProcess entry. Lazy ONNX session, handle `align` messages, post results back |
| `src/main/transcription/forced-aligner.ts` | rewrite internals (public API unchanged) | IPC client: own the worker handle, route calls, supervise lifecycle |
| `src/main/transcription/forced-alignment.ts` | edit `groupSegmentsForAlignment` + `AlignmentWindow` type | Emit `kind:'skip'` for windows whose audio span exceeds the cap |
| `src/main/transcription/file-transcription.ts` | edit window loop | Handle `kind:'skip'`: keep original timestamps, log, skip IPC |
| `electron.vite.config.ts` | add second main entry | Build worker as `out/main/alignment-worker.cjs` |
| `electron-builder.yml` | add `asarUnpack` entry | Make onnxruntime-node `.node` binaries dlopen-able in prod |
| `tests/main/forced-alignment-apply.test.ts` | update existing grouping tests | Migrate to new `AlignmentWindow` union return type |
| `tests/main/forced-alignment-grouping.test.ts` | create | New cases for `kind:'skip'` emission and ordering |

---

## Task 1: Worker skeleton + vite multi-entry (smoke: fork + native module loadability)

**Goal:** Verify Electron 40 `utilityProcess.fork` can spawn a worker that successfully `require`s `onnxruntime-node`. No real alignment work yet — just prove the runtime can do it.

**Files:**
- Create: `src/main/transcription/alignment-worker.ts`
- Modify: `electron.vite.config.ts`
- Modify: `src/main/transcription/forced-aligner.ts` (add a temporary `smokeFork()` method, removed in Task 5)

- [ ] **Step 1: Create the worker entry**

Create `src/main/transcription/alignment-worker.ts`:

```ts
// Electron utilityProcess entry for forced-alignment ONNX inference.
// Task 1: smoke only — load onnxruntime-node and echo a 'ping' message.
// Real handler lands in Task 5.

import 'onnxruntime-node'   // verify the native module loads in this process

const port = process.parentPort
if (!port) throw new Error('alignment-worker: process.parentPort missing')

port.on('message', (event) => {
  const msg = event.data as { id?: number; type?: string }
  if (msg?.type === 'ping') {
    port.postMessage({ id: msg.id, ok: true, result: 'pong' })
    return
  }
  port.postMessage({ id: msg?.id, ok: false, error: `unknown message type: ${msg?.type}` })
})

// Diagnostic boot line — the parent forwards stdio.
console.log('[alignment-worker] booted; onnxruntime-node loaded')
```

- [ ] **Step 2: Add the worker as a second main entry in vite config**

Modify `electron.vite.config.ts`. Replace the `main` block:

```ts
import { resolve } from 'path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  main: {
    build: {
      rollupOptions: {
        input: {
          index: resolve('src/main/index.ts'),
          'alignment-worker': resolve('src/main/transcription/alignment-worker.ts'),
        },
        output: {
          format: 'cjs',
          entryFileNames: '[name].cjs',
        },
      },
    },
  },
  preload: {
    build: {
      rollupOptions: {
        output: {
          format: 'cjs',
          entryFileNames: '[name].cjs',
        },
      },
    },
  },
  renderer: {
    resolve: {
      alias: {
        '@': resolve('src/renderer'),
      },
    },
    plugins: [react()],
  },
})
```

- [ ] **Step 3: Verify the worker compiles**

Run: `npx electron-vite build`
Expected: build succeeds; `out/main/index.cjs` and `out/main/alignment-worker.cjs` both exist.

```bash
npx electron-vite build && ls -la out/main/*.cjs
```

Expected output includes:
```
out/main/alignment-worker.cjs
out/main/index.cjs
```

- [ ] **Step 4: Add a temporary smoke method to ForcedAlignerManager**

Modify `src/main/transcription/forced-aligner.ts`. Add this method to the class (near the bottom, before the closing brace):

```ts
  /**
   * TASK 1 SMOKE — removed in Task 5.
   * Forks the alignment worker, sends a ping, awaits pong, kills it.
   * Returns the round-trip ms or throws.
   */
  async smokeFork(): Promise<{ rttMs: number }> {
    const { utilityProcess } = await import('electron')
    const path = await import('path')
    const workerPath = path.join(__dirname, 'alignment-worker.cjs')
    const child = utilityProcess.fork(workerPath, [], {
      serviceName: 'forced-aligner-smoke',
      stdio: 'inherit',
    })
    const start = Date.now()
    return new Promise<{ rttMs: number }>((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill()
        reject(new Error('smokeFork: timeout'))
      }, 10_000)
      child.on('message', (msg: { id?: number; ok?: boolean; result?: string; error?: string }) => {
        clearTimeout(timer)
        child.kill()
        if (msg.ok && msg.result === 'pong') {
          resolve({ rttMs: Date.now() - start })
        } else {
          reject(new Error(`smokeFork: unexpected reply: ${JSON.stringify(msg)}`))
        }
      })
      child.on('exit', (code) => {
        clearTimeout(timer)
        if (code !== 0 && code !== null) {
          reject(new Error(`smokeFork: worker exited with code ${code} before reply`))
        }
      })
      // Send the ping after the process has had a chance to attach its message handler.
      // utilityProcess.fork resolves the spawn synchronously; messages queue safely.
      child.postMessage({ id: 1, type: 'ping' })
    })
  }
```

- [ ] **Step 5: Wire a temporary IPC handler to invoke the smoke**

Find `src/main/ipc.ts`. Add one temporary IPC handler so the renderer (or a manual `ipcRenderer.invoke` from devtools) can trigger the smoke. Search for an existing alignment-related ipc handler block to colocate; if none, add at the end before the export.

```ts
// TASK 1 SMOKE — remove in Task 5.
ipcMain.handle('alignment:smoke-fork', async () => {
  return forcedAlignerManager.smokeFork()
})
```

(Replace `forcedAlignerManager` with the actual variable name used in `ipc.ts`. Check the file first — typically `forcedAligner` or similar.)

- [ ] **Step 6: Run the smoke and confirm both fork and onnxruntime-node load**

Run the dev app:
```bash
npm run dev
```

In the renderer's devtools console:
```js
await window.electron.ipcRenderer.invoke('alignment:smoke-fork')
```

Expected:
- Returns `{ rttMs: <small number, likely 50-500> }`
- Main process stdout shows `[alignment-worker] booted; onnxruntime-node loaded`
- App does not crash

If `require('onnxruntime-node')` fails inside the worker (the spec's Risk #1), this step surfaces it — the worker exits non-zero before sending pong, and `smokeFork` rejects with the exit-code error. Stop and investigate before proceeding.

- [ ] **Step 7: Commit**

```bash
git add src/main/transcription/alignment-worker.ts \
        electron.vite.config.ts \
        src/main/transcription/forced-aligner.ts \
        src/main/ipc.ts
git commit -m "$(cat <<'MSG'
chore(alignment): scaffold utility-process worker with ping/pong smoke

Adds the worker entry, vite multi-entry build, and a temporary
smokeFork()/ipc handler used to verify utilityProcess can spawn a
process and require onnxruntime-node on Electron 40 before
investing in real IPC. Smoke + handler removed in the manager
rewrite (Task 5).
MSG
)"
```

---

## Task 2: asarUnpack onnxruntime-node + verify prod packaging

**Goal:** Confirm the worker can dlopen onnxruntime-node's `.node` binaries in a packaged build. Without `asarUnpack`, the prod app fails on first alignment.

**Files:**
- Modify: `electron-builder.yml`

- [ ] **Step 1: Add onnxruntime-node to asarUnpack**

Modify `electron-builder.yml`. Find the `asarUnpack:` block (currently has `node-llama-cpp`, `whisper-node`, `ffmpeg-static`). Add:

```yaml
asarUnpack:
  - node_modules/node-llama-cpp/**
  - node_modules/@node-llama-cpp/**
  - node_modules/whisper-node/**
  - node_modules/ffmpeg-static/**
  - node_modules/onnxruntime-node/**
```

- [ ] **Step 2: Build a packaged dmg**

Run:
```bash
npm run build
npx electron-builder --mac dmg --publish never
```

Expected: build completes without errors. Output dmg in `dist/`.

- [ ] **Step 3: Verify the unpacked tree contains onnxruntime-node natives**

After packaging, the unpacked app sits at `dist/mac-arm64/VoiceTypeLocal.app` (or similar). Check:

```bash
ls dist/mac-arm64/*.app/Contents/Resources/app.asar.unpacked/node_modules/onnxruntime-node/bin/
```

Expected: `.node` files present (e.g. `napi-v3/darwin/arm64/onnxruntime_binding.node`).

- [ ] **Step 4: Smoke-launch the packaged app, run smoke-fork**

Open `dist/mac-arm64/VoiceTypeLocal.app`. In its devtools (View → Developer Tools or equivalent shortcut wired in the app):

```js
await window.electron.ipcRenderer.invoke('alignment:smoke-fork')
```

Expected: same `{ rttMs }` reply as in dev. If this fails, the issue is packaging, not Electron — likely the worker's resolved `__dirname` or the `.node` binary path. Fix before proceeding.

- [ ] **Step 5: Commit**

```bash
git add electron-builder.yml
git commit -m "$(cat <<'MSG'
chore(build): asarUnpack onnxruntime-node for utility-process loadability

The forked alignment worker requires('onnxruntime-node'), which dlopens
.node binaries that asar cannot serve. Verified with electron-builder
mac dmg + smoke fork in the packaged app.
MSG
)"
```

---

## Task 3: Windower defense — emit `kind:'skip'` for oversized windows (TDD)

**Goal:** Change `groupSegmentsForAlignment` to return a discriminated union; classify any window whose audio span exceeds `maxWindowMs` as `{kind:'skip'}` so it bypasses ONNX.

**Files:**
- Modify: `src/main/transcription/forced-alignment.ts:289-327`
- Modify: `tests/main/forced-alignment-apply.test.ts` (existing tests adapt to new shape)
- Create: `tests/main/forced-alignment-grouping.test.ts`

- [ ] **Step 1: Write failing tests for the new return shape**

Create `tests/main/forced-alignment-grouping.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { groupSegmentsForAlignment } from '../../src/main/transcription/forced-alignment'
import type { TranscriptSegment } from '../../src/shared/types'

const seg = (startMs: number, endMs: number, text: string): TranscriptSegment =>
  ({ startMs, endMs, text })

describe('groupSegmentsForAlignment skip-window classification', () => {
  it('marks a single oversized segment as kind:skip', () => {
    const segments = [seg(0, 131_000, '準備進入臺鐵喵務處')]   // 131s, the real crash case
    const windows = groupSegmentsForAlignment(segments, 30_000)
    expect(windows).toHaveLength(1)
    expect(windows[0]).toEqual({
      kind: 'skip',
      segments,
    })
  })

  it('emits skip between two normal align windows in correct order', () => {
    const segments = [
      seg(0, 5000, '前面'),
      seg(5000, 50_000, '中間一段非常長的話'),    // 45s alone — skip
      seg(50_000, 55_000, '後面'),
    ]
    const windows = groupSegmentsForAlignment(segments, 30_000)
    expect(windows).toHaveLength(3)
    expect(windows[0].kind).toBe('align')
    expect(windows[1].kind).toBe('skip')
    expect(windows[2].kind).toBe('align')
    expect(windows[0].segments.map(s => s.text).join('')).toBe('前面')
    expect(windows[1].segments.map(s => s.text).join('')).toBe('中間一段非常長的話')
    expect(windows[2].segments.map(s => s.text).join('')).toBe('後面')
  })

  it('does not mark exactly-at-cap window as skip', () => {
    const segments = [seg(0, 30_000, 'A')]   // exactly 30s — still alignable
    const windows = groupSegmentsForAlignment(segments, 30_000)
    expect(windows).toHaveLength(1)
    expect(windows[0].kind).toBe('align')
  })

  it('keeps multi-segment windows as align even when total spans many segments', () => {
    const segments = [
      seg(0, 10_000, '一'),
      seg(10_000, 20_000, '二'),
      seg(20_000, 30_000, '三'),
    ]
    const windows = groupSegmentsForAlignment(segments, 30_000)
    expect(windows).toHaveLength(1)
    expect(windows[0].kind).toBe('align')
  })

  it('emits two consecutive skip windows when two oversized segments are adjacent', () => {
    const segments = [
      seg(0, 60_000, '長一'),
      seg(60_000, 130_000, '長二'),
    ]
    const windows = groupSegmentsForAlignment(segments, 30_000)
    expect(windows).toHaveLength(2)
    expect(windows[0].kind).toBe('skip')
    expect(windows[1].kind).toBe('skip')
  })
})
```

- [ ] **Step 2: Update existing tests in `forced-alignment-apply.test.ts` to the new shape**

Modify `tests/main/forced-alignment-apply.test.ts`. Replace the `describe('groupSegmentsForAlignment', …)` block at lines 38-82 with:

```ts
describe('groupSegmentsForAlignment', () => {
  const seg = (startMs: number, endMs: number, text: string): TranscriptSegment => ({ startMs, endMs, text })

  it('returns empty for empty input', () => {
    expect(groupSegmentsForAlignment([], 30_000)).toEqual([])
  })

  it('keeps everything in one window when total span ≤ limit', () => {
    const segments = [seg(0, 5000, '一'), seg(5000, 10000, '二'), seg(10000, 15000, '三')]
    const windows = groupSegmentsForAlignment(segments, 30_000)
    expect(windows).toHaveLength(1)
    expect(windows[0]).toEqual({ kind: 'align', startMs: 0, endMs: 15000, segments })
  })

  it('splits when adding next segment would exceed the limit', () => {
    const segments = [
      seg(0, 10000, '甲'),       // 10s
      seg(10000, 20000, '乙'),   // 20s cumulative
      seg(20000, 35000, '丙'),   // 35s cumulative — would exceed 30s, flush
      seg(35000, 40000, '丁'),
    ]
    const windows = groupSegmentsForAlignment(segments, 30_000)
    expect(windows).toHaveLength(2)
    for (const w of windows) expect(w.kind).toBe('align')
    expect(windows[0].segments.map(s => s.text).join('')).toBe('甲乙')
    if (windows[0].kind === 'align') expect(windows[0].endMs).toBe(20000)
    expect(windows[1].segments.map(s => s.text).join('')).toBe('丙丁')
    if (windows[1].kind === 'align') {
      expect(windows[1].startMs).toBe(20000)
      expect(windows[1].endMs).toBe(40000)
    }
  })
})
```

(The old "puts an over-limit single segment alone in its own window" test is replaced by the more specific `kind:'skip'` test in the new file.)

- [ ] **Step 3: Run tests, confirm they fail**

```bash
npx vitest run tests/main/forced-alignment-apply.test.ts tests/main/forced-alignment-grouping.test.ts
```

Expected: TypeScript errors and/or assertion failures referencing `kind`. Counts: at least 5 failing tests in grouping, plus the existing apply tests breaking on the `kind` field expectation.

- [ ] **Step 4: Update the type and the function**

Modify `src/main/transcription/forced-alignment.ts`. Find the existing `groupSegmentsForAlignment` (around line 297-327) and replace the type plus function:

```ts
/**
 * A window of segments destined for forced alignment.
 *
 * - `align`: the audio span fits within `maxWindowMs`; send to wav2vec2.
 * - `skip`:  a single segment's own span exceeds `maxWindowMs`. Sending
 *            it to wav2vec2 would OOM (attention is O(T²)). Caller should
 *            keep the original Whisper timestamps for these segments.
 */
export type AlignmentWindow =
  | { kind: 'align'; startMs: number; endMs: number; segments: TranscriptSegment[] }
  | { kind: 'skip'; segments: TranscriptSegment[] }

/**
 * Group whisper segments into windows of at most `maxWindowMs` audio span.
 * Greedy: a window ends when adding the next segment would exceed the
 * limit. A segment whose own span exceeds the limit is emitted as a
 * `kind:'skip'` window — the caller bypasses alignment for it.
 */
export function groupSegmentsForAlignment(
  segments: TranscriptSegment[],
  maxWindowMs: number
): AlignmentWindow[] {
  const out: AlignmentWindow[] = []
  if (segments.length === 0) return out

  let currentStart = segments[0].startMs
  let currentSegs: TranscriptSegment[] = []

  const flushAlign = () => {
    if (currentSegs.length === 0) return
    out.push({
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
      // Single segment too big: flush any pending align window first,
      // then emit this segment alone as skip.
      flushAlign()
      out.push({ kind: 'skip', segments: [seg] })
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
  return out
}
```

- [ ] **Step 5: Run tests, confirm they pass**

```bash
npx vitest run tests/main/forced-alignment-apply.test.ts tests/main/forced-alignment-grouping.test.ts
```

Expected: all green.

- [ ] **Step 6: Run full test suite to catch any other consumers**

```bash
npx vitest run
```

Expected: all green. If anything fails because it consumed the old return shape (e.g. unexpected typecheck breaks), fix the consumer in this commit — the type change is the contract change.

- [ ] **Step 7: Typecheck**

```bash
npx tsc --noEmit
```

Expected: clean. If `file-transcription.ts` complains about `window.startMs` etc., that's expected — Task 4 fixes it.

If the typecheck breaks ONLY in `file-transcription.ts:617-660`, proceed to commit (the call site update is the next task). If anywhere else, fix here.

- [ ] **Step 8: Commit**

```bash
git add src/main/transcription/forced-alignment.ts \
        tests/main/forced-alignment-apply.test.ts \
        tests/main/forced-alignment-grouping.test.ts
git commit -m "$(cat <<'MSG'
feat(alignment): emit skip window when a single segment exceeds the cap

groupSegmentsForAlignment now returns AlignmentWindow union: 'align'
windows are aligned via wav2vec2 as before; 'skip' windows are emitted
when a single segment's audio span is longer than maxWindowMs (e.g.
the 131s segment that crashed the app on 2026-04-26). Caller will
preserve original Whisper timestamps for skip windows in the next
commit.
MSG
)"
```

---

## Task 4: Handle `kind:'skip'` at the call site (finishes fix A)

**Goal:** Update the per-window loop in `file-transcription.ts` to treat skip windows as a no-op alignment pass that keeps Whisper's original timestamps.

**Files:**
- Modify: `src/main/transcription/file-transcription.ts:617-658`

- [ ] **Step 1: Update the window loop**

Modify `src/main/transcription/file-transcription.ts`. Find the existing `for (let w = 0; w < windows.length; w++)` block (~lines 617-658) and replace with:

```ts
            for (let w = 0; w < windows.length; w++) {
              const window = windows[w]

              if (window.kind === 'skip') {
                fileTranscribeLog('alignment.window.skip', {
                  jobId,
                  chunk: i + 1,
                  window: w + 1,
                  of: windows.length,
                  reason: 'segment exceeds maxWindowMs',
                  segmentCount: window.segments.length,
                  segmentSpanMs:
                    window.segments[0].endMs - window.segments[0].startMs,
                  textPreview: window.segments[0].text.slice(0, 30),
                })
                realigned.push(...window.segments)
                continue
              }

              const startSample = Math.max(
                0,
                Math.round(window.startMs / 1000 * ALIGNMENT_SAMPLE_RATE)
              )
              const endSample = Math.min(
                samples.length,
                Math.round(window.endMs / 1000 * ALIGNMENT_SAMPLE_RATE)
              )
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

- [ ] **Step 2: Typecheck**

```bash
npx tsc --noEmit
```

Expected: clean. The discriminant narrows `window` correctly inside each branch.

- [ ] **Step 3: Run tests**

```bash
npx vitest run
```

Expected: all green.

- [ ] **Step 4: Manual smoke — transcribe a normal file**

```bash
npm run dev
```

In the app: transcribe any audio file that does NOT contain a 100+s segment. Watch `~/Library/Application Support/VoiceTypeLocal/logs/file-transcribe.log`.

Expected: `alignment.window.infer.start` / `.done` for every window, no `alignment.window.skip` entries, alignment quality unchanged.

- [ ] **Step 5: Commit**

```bash
git add src/main/transcription/file-transcription.ts
git commit -m "$(cat <<'MSG'
feat(alignment): keep original timestamps for skip windows

When the windower returns a kind:'skip' window (single segment whose
span exceeds the cap), bypass wav2vec2 inference and push the
segment(s) into the realigned list with their original Whisper
timestamps. Logs alignment.window.skip with reason and segment span.
MSG
)"
```

---

## Task 5: Real worker logic — lazy session + align handler (worker side of fix B)

**Goal:** Replace the Task 1 ping handler with the real `align` message handler that lazy-loads the ONNX session and runs `forcedAlignSamples`.

**Files:**
- Modify: `src/main/transcription/alignment-worker.ts`

- [ ] **Step 1: Rewrite the worker**

Replace the entire contents of `src/main/transcription/alignment-worker.ts`:

```ts
// Electron utilityProcess entry for forced-alignment ONNX inference.
//
// Forked by ForcedAlignerManager. Reads modelPath and vocabPath from
// process.argv, lazy-loads an ONNX session on first 'align' message,
// and serves align requests sequentially. A native crash inside ONNX
// kills only this process; the parent observes 'exit' and respawns
// us on the next call.

import {
  forcedAlignSamples,
  loadAlignmentSession,
  type AlignmentSession,
  type CharTimestamp,
} from './forced-alignment'

type AlignRequest = {
  id: number
  type: 'align'
  samples: Float32Array
  text: string
}

type Reply =
  | { id: number; ok: true; result: CharTimestamp[] }
  | { id: number; ok: false; error: string }

const port = process.parentPort
if (!port) throw new Error('alignment-worker: process.parentPort missing')

// argv layout (Electron utilityProcess passes the user-supplied args after
// the executable + script paths): [..., modelPath, vocabPath]
const argv = process.argv
if (argv.length < 2) {
  console.error('[alignment-worker] missing modelPath / vocabPath in argv')
  process.exit(2)
}
const modelPath = argv[argv.length - 2]
const vocabPath = argv[argv.length - 1]

let sessionPromise: Promise<AlignmentSession> | null = null
const getSession = (): Promise<AlignmentSession> => {
  if (!sessionPromise) {
    const start = Date.now()
    sessionPromise = loadAlignmentSession(modelPath, vocabPath).then((s) => {
      console.log(`[alignment-worker] session loaded in ${Date.now() - start}ms`)
      return s
    })
  }
  return sessionPromise
}

port.on('message', async (event) => {
  const msg = event.data as AlignRequest
  if (msg?.type !== 'align') {
    const reply: Reply = {
      id: msg?.id ?? -1,
      ok: false,
      error: `unknown message type: ${(msg as { type?: string })?.type}`,
    }
    port.postMessage(reply)
    return
  }
  try {
    const session = await getSession()
    const result = await forcedAlignSamples(msg.samples, msg.text, session)
    const reply: Reply = { id: msg.id, ok: true, result }
    port.postMessage(reply)
  } catch (error) {
    const reply: Reply = {
      id: msg.id,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    }
    port.postMessage(reply)
  }
})

console.log('[alignment-worker] booted')
console.log(`[alignment-worker] modelPath=${modelPath}`)
console.log(`[alignment-worker] vocabPath=${vocabPath}`)
```

- [ ] **Step 2: Build and verify worker compiles**

```bash
npx electron-vite build
```

Expected: no errors. `out/main/alignment-worker.cjs` rebuilt.

- [ ] **Step 3: Commit**

```bash
git add src/main/transcription/alignment-worker.ts
git commit -m "$(cat <<'MSG'
feat(alignment): worker handles align messages with lazy ONNX session

Replaces the Task 1 ping handler with the real protocol: align
messages carrying {id, samples, text} produce {id, ok, result} or
{id, ok, error}. Model + vocab paths come from argv; session loads
lazily on first request and is cached for the worker's lifetime.

Manager rewrite (Task 6) wires this into the public API.
MSG
)"
```

---

## Task 6: Rewrite ForcedAlignerManager as IPC client (main side of fix B)

**Goal:** Public API of `ForcedAlignerManager` unchanged; internals replaced with utilityProcess client (lazy fork, pendingCalls map, exit handling, 30s timeout). Removes the Task 1 smoke method and IPC handler.

**Files:**
- Modify: `src/main/transcription/forced-aligner.ts` (rewrite `forcedAlign` / `forcedAlignSamples` / drop `getOrCreateSession`)
- Modify: `src/main/ipc.ts` (remove the smoke handler from Task 1)

- [ ] **Step 1: Rewrite ForcedAlignerManager**

Replace the entire contents of `src/main/transcription/forced-aligner.ts`:

```ts
import { app, utilityProcess, type UtilityProcess } from 'electron'
import { createWriteStream, existsSync, mkdirSync, renameSync, statSync, unlinkSync } from 'fs'
import { join } from 'path'
import { Readable, Transform } from 'stream'
import { pipeline } from 'stream/promises'
import { ALIGNMENT_MODEL } from '../../shared/alignment-model'
import type { AlignmentModelStatus } from '../../shared/types'
import {
  forcedAlign as forcedAlignBuffer,
  type CharTimestamp,
} from './forced-alignment'
import { fileTranscribeLog, memSnapshotMB } from './transcribe-log'

type PendingCall = {
  resolve: (result: CharTimestamp[]) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

const CALL_TIMEOUT_MS = 30_000

/**
 * Manages the lifecycle of the wav2vec2 alignment ONNX model and the
 * utility process that runs it. Mirrors the structure of WhisperManager.
 *
 * Process model: ONNX inference runs in a forked utilityProcess so that
 * an allocator failure (e.g. wav2vec2 OOM on an oversized window) only
 * kills that process, never the Electron main. The worker is lazy-spawned
 * on first alignment call and respawned automatically after a crash.
 */
export class ForcedAlignerManager {
  private downloadAbort: AbortController | null = null
  private currentStatus: AlignmentModelStatus = { state: 'not-downloaded' }

  // Worker lifecycle
  private worker: UtilityProcess | null = null
  private pendingCalls = new Map<number, PendingCall>()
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
      } catch {
        // ignore
      }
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

  /** Force-kill the worker (e.g. on model delete). Pending calls reject. */
  private killWorker(reason: string): void {
    if (!this.worker) return
    const w = this.worker
    this.worker = null
    this.rejectAllPending(new Error(`alignment worker killed: ${reason}`))
    try { w.kill() } catch { /* ignore */ }
  }

  private rejectAllPending(error: Error): void {
    for (const [, call] of this.pendingCalls) {
      clearTimeout(call.timer)
      call.reject(error)
    }
    this.pendingCalls.clear()
  }

  private ensureWorker(): UtilityProcess {
    if (this.worker) return this.worker
    if (!this.isDownloaded()) {
      throw new Error('alignment model not downloaded')
    }
    const workerPath = join(__dirname, 'alignment-worker.cjs')
    fileTranscribeLog('aligner.worker.fork', {
      workerPath,
      modelPath: this.modelPath(),
      vocabPath: this.vocabPath(),
      mem: memSnapshotMB(),
    })
    const w = utilityProcess.fork(
      workerPath,
      [this.modelPath(), this.vocabPath()],
      {
        serviceName: 'forced-aligner',
        stdio: 'inherit',
      }
    )
    w.on('message', (msg: { id?: number; ok?: boolean; result?: CharTimestamp[]; error?: string }) => {
      if (typeof msg?.id !== 'number') return
      const call = this.pendingCalls.get(msg.id)
      if (!call) return
      this.pendingCalls.delete(msg.id)
      clearTimeout(call.timer)
      if (msg.ok && msg.result) {
        call.resolve(msg.result)
      } else {
        call.reject(new Error(msg.error ?? 'alignment worker error'))
      }
    })
    w.on('exit', (code) => {
      fileTranscribeLog('aligner.worker.exit', {
        code,
        pendingCount: this.pendingCalls.size,
      })
      this.worker = null
      this.rejectAllPending(new Error(`alignment worker exited (code=${code})`))
    })
    this.worker = w
    return w
  }

  async forcedAlign(wavBuffer: Buffer, text: string): Promise<CharTimestamp[]> {
    // wavBufferToFloat32 is on the main side (pure transform); converting
    // here keeps the worker's input contract simple (Float32Array, text).
    return forcedAlignBuffer(wavBuffer, text, {
      // forcedAlignBuffer's third arg is an AlignmentSession in the old
      // direct API. We bypass that by just decoding the buffer here.
      sampleRate: 16000,
    } as never).then(() => {
      throw new Error('forcedAlign should route through forcedAlignSamples')
    })
  }

  async forcedAlignSamples(samples: Float32Array, text: string): Promise<CharTimestamp[]> {
    if (text.length === 0) return []
    const w = this.ensureWorker()
    const id = this.nextId++
    return new Promise<CharTimestamp[]>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pendingCalls.delete(id)) {
          reject(new Error(`alignment call ${id} timed out after ${CALL_TIMEOUT_MS}ms`))
        }
      }, CALL_TIMEOUT_MS)
      this.pendingCalls.set(id, { resolve, reject, timer })
      w.postMessage({ id, type: 'align', samples, text })
    })
  }
}
```

**Note:** the temporary `forcedAlign(buffer, text)` path looks awkward above because the old code used a session object that no longer exists on the main side. The clean fix is to decode the WAV buffer inline. Replace the `forcedAlign` method body with the proper inline decode:

```ts
  async forcedAlign(wavBuffer: Buffer, text: string): Promise<CharTimestamp[]> {
    // Decode WAV → Float32 here (was previously done inside forced-alignment.ts
    // when the session was main-side). The worker now only knows about samples.
    const samples = wavBufferToFloat32(wavBuffer)
    return this.forcedAlignSamples(samples, text)
  }
```

…and import `wavBufferToFloat32` from `forced-alignment.ts`. Update the imports block:

```ts
import {
  wavBufferToFloat32,
  type CharTimestamp,
} from './forced-alignment'
```

(Remove the `forcedAlign as forcedAlignBuffer` import — we no longer use the function exported from `forced-alignment.ts`.)

For this to work, `wavBufferToFloat32` must be exported from `forced-alignment.ts`. Check first; if it's not exported, also modify `forced-alignment.ts` to add `export` in front of `function wavBufferToFloat32`.

- [ ] **Step 2: Confirm wavBufferToFloat32 export**

```bash
grep -n "wavBufferToFloat32" src/main/transcription/forced-alignment.ts
```

If the function is not `export`ed, modify `src/main/transcription/forced-alignment.ts` to add `export` to its declaration.

- [ ] **Step 3: Remove the Task 1 smoke handler**

Modify `src/main/ipc.ts`. Remove the `ipcMain.handle('alignment:smoke-fork', …)` block added in Task 1, Step 5.

- [ ] **Step 4: Build and typecheck**

```bash
npx electron-vite build && npx tsc --noEmit
```

Expected: clean.

- [ ] **Step 5: Run tests**

```bash
npx vitest run
```

Expected: all green. (Manager has no unit tests; we follow the existing pattern.)

- [ ] **Step 6: Manual smoke — transcribe a normal short file end-to-end**

```bash
npm run dev
```

Transcribe a short audio file (~30 seconds). Watch:
- `~/Library/Application Support/VoiceTypeLocal/logs/file-transcribe.log` — should show `aligner.worker.fork`, then per-window `alignment.window.infer.start` / `.done`, no `aligner.worker.exit`.
- Process list (e.g. Activity Monitor or `ps`): a child `Electron Helper (Plugin)` named `forced-aligner` appears during transcription.

Expected: alignment quality matches pre-refactor (per-character timestamps look the same). No app crash.

- [ ] **Step 7: Commit**

```bash
git add src/main/transcription/forced-aligner.ts \
        src/main/transcription/forced-alignment.ts \
        src/main/ipc.ts
git commit -m "$(cat <<'MSG'
feat(alignment): route alignment through utility-process worker

ForcedAlignerManager keeps its public surface (forcedAlign /
forcedAlignSamples / download / delete / status) but now forks
alignment-worker.ts on first call and dispatches each align over
postMessage with id-correlated replies. Worker exit rejects all
pending calls; the next call lazily respawns. 30s per-call timeout
guards against worker hangs.

Removes the Task 1 ping/pong smoke handler.
MSG
)"
```

---

## Task 7: End-to-end verification on the crash-y file + worker-exit drill

**Goal:** Prove the two failure modes the design promises to handle: (1) the original 131s-segment file no longer crashes the app, and (2) when the worker dies, the chunk falls back and the next chunk respawns the worker.

**Files:** none modified — this task is verification.

- [ ] **Step 1: Reproduce the original crash file successfully**

Transcribe the same file that produced `Electron-2026-04-26-111929.ips`. (User has it locally; check recent transcription history at `~/Library/Application Support/VoiceTypeLocal/file-transcriptions/`.)

Expected log pattern in `file-transcribe.log`:
- For chunks containing the long segment: an `alignment.window.skip` line with `reason: "segment exceeds maxWindowMs"` and `segmentSpanMs` ~131000.
- All other windows in those chunks log `alignment.window.infer.done` normally.
- No `aligner.worker.exit` line.
- Job completes; output contains the full transcript.

- [ ] **Step 2: Drill the worker-crash recovery path**

Temporarily make the windower hostile to verify auto-respawn. Edit `src/main/transcription/forced-alignment.ts` `groupSegmentsForAlignment` and remove the skip emission (replace `if (segSpan > maxWindowMs)` block with a no-op) for this drill only — DO NOT COMMIT.

Re-run the same crash file. Expected:
- `alignment.window.infer.start` for the giant window with `samples: 2_101_440`.
- `aligner.worker.exit` line appears (worker SIGTRAPs).
- `alignment.chunk.fallback` line appears (the chunk reverts to Whisper original timestamps).
- The app stays running.
- The next chunk's first call triggers a new `aligner.worker.fork` line, model loads again, alignment resumes.
- Job completes successfully.

Then: `git checkout -- src/main/transcription/forced-alignment.ts` to restore the skip path.

- [ ] **Step 3: Squash whisper.ts unstaged change concern**

The branch has an unrelated unstaged change in `src/main/transcription/whisper.ts` (VAD addition) that should NOT be in this PR. Verify it's still unstaged and untouched:

```bash
git status --short
git diff src/main/transcription/whisper.ts | head -20
```

Expected: still shows the `-sns` and `--vad` additions, and these are NOT part of any commit on the branch since `2a681fe`.

If you accidentally staged it, `git restore --staged src/main/transcription/whisper.ts`.

- [ ] **Step 4: Final commit (if any cleanup needed)**

If Steps 1-2 surfaced a small bug that needed a fix, commit it. Otherwise, no commit — verification is its own reward.

```bash
git log feat/precise-timestamp-alignment --oneline ^main
```

Expected commit list (top to bottom, most recent first):
- `feat(alignment): route alignment through utility-process worker` (Task 6)
- `feat(alignment): worker handles align messages with lazy ONNX session` (Task 5)
- `feat(alignment): keep original timestamps for skip windows` (Task 4)
- `feat(alignment): emit skip window when a single segment exceeds the cap` (Task 3)
- `chore(build): asarUnpack onnxruntime-node for utility-process loadability` (Task 2)
- `chore(alignment): scaffold utility-process worker with ping/pong smoke` (Task 1)
- `docs(alignment): design spec for utility-process isolation + windower defense` (already on branch)
- (plus the 5 prior alignment commits)

---

## Self-review checklist (already performed)

- **Spec coverage:** Every spec section has a task. Process model + lifecycle = Tasks 1, 5, 6. IPC protocol = Tasks 1 (skeleton) + 5 (real). Windower defense = Task 3. Call site = Task 4. Build wiring = Tasks 1, 2. Risk #1 (utilityProcess + native) = Task 1 Step 6 explicit. Risk #2 (asarUnpack) = Task 2. Risk #3 (Float32Array clone) = covered by Task 6 Step 6 manual smoke (a real Float32Array roundtrips and ONNX produces real char timestamps; clone failure would surface as either deserialization error or wrong-shape input).
- **Placeholder scan:** No "TBD", "implement later", "handle edge cases", or naked references. All code blocks complete.
- **Type consistency:** `AlignmentWindow` union is defined in Task 3, consumed in Task 4. `CharTimestamp` reused from existing file. `UtilityProcess` typed via `import type { UtilityProcess } from 'electron'`. Method names (`ensureWorker`, `killWorker`, `rejectAllPending`, `forcedAlignSamples`, `forcedAlign`) are consistent across tasks.
