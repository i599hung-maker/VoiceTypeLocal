# Alignment in a Utility Process — Design

**Date:** 2026-04-26
**Branch:** `feat/precise-timestamp-alignment`
**Status:** Approved, pending implementation plan

## Background

The forced-alignment pass (wav2vec2 ONNX inference) currently runs in the Electron main process via `onnxruntime-node`. When the model receives a tensor too large for the Conv layer's aligned-allocation path, the process traps (`SIGTRAP` from `libc++abi` after `std::bad_alloc` in `operator new(size, std::align_val_t)`), which kills the whole Electron app.

Four prior commits attempted to address this at the allocator layer:

- `8d4cbd9` — window long chunks for wav2vec2 inference (avoid OOM)
- `047cd3a` — pin alignment model URLs to hosted INT8 ONNX
- `75e142e` — add detailed sync-flushed logging for crash diagnosis
- `2a681fe` — disable ONNX memory arena to prevent BFCArena OOM trap

Each shifted the trap to a different layer. The 2026-04-26 crash log shows the actual root cause: `groupSegmentsForAlignment` does not split a single segment that is itself longer than the window cap. Whisper occasionally emits 100+ second segments (long silence with one trailing phrase). The windower passed a 2,101,440-sample tensor (131 s @ 16 kHz, single segment "準備進入臺鐵喵務處") to wav2vec2, whose attention is O(T²), and the Conv allocation tripped.

This design addresses two issues together:

1. **Process isolation (B)** — move ONNX execution out of the main process so any future allocator failure does not kill the app.
2. **Defensive windowing (A)** — clamp `groupSegmentsForAlignment` so the worker never receives a window longer than the cap, even when a single Whisper segment exceeds it.

## Goals

- A wav2vec2 OOM no longer crashes the Electron main process. The current chunk falls back to Whisper's original timestamps; the app continues.
- Subsequent transcription jobs in the same session still benefit from alignment (auto-respawn the worker).
- `ForcedAlignerManager`'s public surface is unchanged; call sites do not move.
- Lazy startup: users who never trigger alignment pay zero process / memory cost.

## Non-goals

- Replacing onnxruntime-node, switching execution providers, or changing the alignment model.
- Concurrent alignment of multiple windows in parallel inside one job. Calls remain sequential per chunk.
- A circuit breaker for repeated worker crashes. (May add later if telemetry shows it's needed.)

## Architecture

```
Main process                                          Utility process
─────────────                                         ─────────────
file-transcription.ts
  ↓ groupSegmentsForAlignment(updated)
  ↓ windows: [{kind:'align'} | {kind:'skip'} | …]
  ↓ for each window:
      kind='skip'  → 用 Whisper 原 timestamps
      kind='align' → ForcedAlignerManager.forcedAlignSamples(slice, text)
                                  ↕ utilityProcess IPC
                                                       alignment-worker.ts (new)
                                                       parentPort.on('message', …)
                                                         lazy loadAlignmentSession()
                                                         forcedAlignSamples()
                                                         postMessage({id, ok, result})

ForcedAlignerManager (rewritten)
  - lazy fork on first align call
  - pendingCalls: Map<id, {resolve, reject, timer}>
  - on worker exit → reject all pending, drop handle (next call respawns)
  - 30 s per-call timeout
```

## Components

### 1. `src/main/transcription/alignment-worker.ts` — new

Utility process entry point. Responsibilities:

- Read `modelPath` and `vocabPath` from `process.argv` (passed at fork time).
- On first `align` message, lazy-call `loadAlignmentSession(modelPath, vocabPath)`. Cache the session for subsequent messages.
- **Session load failure is fatal.** If `loadAlignmentSession` throws, the worker posts `{ok:false, error}` for the triggering call and then `process.exit(1)`. It does NOT keep serving subsequent messages with no session — that would silently eat every future call. Main observes the exit, clears pending, and the next `forcedAlignSamples` call re-forks (which may surface the same load error to the caller, but at least we don't loop forever in a half-dead worker).
- For each `align` message: `forcedAlignSamples(samples, text, session)`, post back `{id, ok, result}` (or `{id, ok:false, error}` on throw — non-fatal; worker keeps serving).
- **No logging from the worker in v1.** `transcribe-log.ts` imports `electron`'s `app` module and writes under `app.getPath('userData')`; behavior in a utility process is unverified and not worth the diversion. Diagnostics surface via main's `message` / `exit` / `error` listeners. (If this proves limiting, route worker stderr → main → `fileTranscribeLog` later.)
- No internal state beyond the cached session and a counter for diagnostics.

### 2. `src/main/transcription/forced-aligner.ts` — rewritten internals

Public API unchanged (download / status / delete / align):

```ts
download(onProgress?): Promise<AlignmentModelStatus>
cancelDownload(): void
delete(): void
isDownloaded(): boolean
getStatus(): AlignmentModelStatus
forcedAlign(wavBuffer, text): Promise<CharTimestamp[]>
forcedAlignSamples(samples, text): Promise<CharTimestamp[]>
```

`forcedAlign(wavBuffer, text)` keeps its signature but runs `wavBufferToFloat32(wavBuffer)` **in main**, then routes through the same internal IPC path as `forcedAlignSamples`. The worker is samples-only — WAV parsing never crosses the IPC boundary. (Matches the existing design comment in `forced-alignment.ts` near `forcedAlign`: "prefer slicing into windows of float32 samples ... to avoid repeated WAV parsing.")

**Removed (no longer meaningful once the session lives in the worker):**

- `getOrCreateSession(): Promise<AlignmentSession>` — currently public on the manager. Replaced by a private `ensureWorker()` that forks the utility process. Any external caller relying on the in-process `AlignmentSession` would be broken by this design; grep before deletion (expected: no callers outside this file + tests).
- `private session: AlignmentSession | null` field — dead after the rewrite.
- `import { loadAlignmentSession, ... } from './forced-alignment'` in this file — only the worker needs `loadAlignmentSession` now. Manager keeps `CharTimestamp` (return type).

New internals:

- `private worker: Electron.UtilityProcess | null`
- `private pendingCalls: Map<number, { resolve, reject, timer }>`
- `private nextId: number`
- `private async ensureWorker(): Promise<void>` — fork if `worker === null`. Throws if the model is not yet downloaded (mirrors today's `getOrCreateSession` behavior). Wires `message`, `exit`, `error` listeners. Resolves once the process is spawned (no separate "ready" handshake; first `align` triggers the worker's lazy load).
- On `exit`: reject every pending Promise with `Error('alignment worker exited')`, clear `pendingCalls`, set `worker = null`. Next `forcedAlignSamples` call re-forks.
- Per-call 30 s timeout: when fired, reject that one Promise (worker keeps running).

### 3. `src/main/transcription/forced-alignment.ts` — small change

`forcedAlignSamples`, `loadAlignmentSession`, `applyAlignmentToSegments` unchanged. The worker imports these.

`groupSegmentsForAlignment` updated:

```ts
// new union type
type AlignmentWindow =
  | { kind: 'align'; startMs: number; endMs: number; segments: TranscriptSegment[] }
  | { kind: 'skip';  segments: TranscriptSegment[] }   // emitted when a single
                                                       // segment exceeds maxWindowMs

export function groupSegmentsForAlignment(
  segments: TranscriptSegment[],
  maxWindowMs: number
): AlignmentWindow[]
```

Behavior change: when iterating segments, before adding a segment to the current window, check whether the segment **itself** exceeds `maxWindowMs`. If so:
1. Close the current `align` window (if any segments are buffered).
2. Emit the oversized segment alone as a `kind:'skip'` window.
3. Start a fresh empty window.

### 4. `src/main/transcription/file-transcription.ts` — call site change

Window loop already lives at lines ~617–658. Update to:

```ts
for (const window of windows) {
  if (window.kind === 'skip') {
    realigned.push(...window.segments)   // keep original Whisper timestamps
    fileTranscribeLog('alignment.window.skip', {
      jobId,
      chunk: i + 1,
      reason: 'segment exceeds maxWindowMs',
      segmentCount: window.segments.length,
      segmentSpanMs: window.segments[0].endMs - window.segments[0].startMs,
    })
    continue
  }
  // existing align path: compute slice, call forcedAlignSamples, log start/done,
  // applyAlignmentToSegments, push.
}
```

The existing `try/catch` around the chunk loop already handles `alignment.chunk.fallback` if the worker dies mid-chunk; no change there.

### 5. `electron.vite.config.ts` — add second main entry

```ts
main: {
  build: {
    rollupOptions: {
      input: {
        index: resolve('src/main/index.ts'),
        'alignment-worker': resolve('src/main/transcription/alignment-worker.ts'),
      },
      output: { format: 'cjs', entryFileNames: '[name].cjs' },
    },
  },
},
```

Worker loaded at runtime via:

```ts
const workerPath = path.join(__dirname, 'alignment-worker.cjs')
utilityProcess.fork(workerPath, [modelPath, vocabPath], { …opts… })
```

### 6. `electron-builder.yml` — asarUnpack

Add to existing `asarUnpack` list:

```yaml
asarUnpack:
  - node_modules/onnxruntime-node/**
  - …existing entries…
```

`onnxruntime-node` ships a `.node` binary that needs `dlopen`-able paths. Without unpack, prod builds fail to load the model in either main or worker.

## IPC protocol

```ts
// main → worker
{ id: number; type: 'align'; samples: Float32Array; text: string }

// worker → main
{ id: number; ok: true;  result: CharTimestamp[] }
{ id: number; ok: false; error: string }
```

- Worker fork passes `[modelPath, vocabPath]` as `argv`. No `init` message needed.
- TypedArrays travel via structured clone (default `postMessage` semantics). For our window cap (~20 s @ 16 kHz @ float32 ≈ 1.28 MB), clone cost is < 5 ms. Not using transferables — keeps the protocol boring.
- **No log channel in v1.** Worker only sends response messages. Main observes liveness/health via `exit` / `error` events plus per-call rejections. Worker's own diagnostics (e.g., session load timing) are dropped in v1 — acceptable because we already log at every call site in main, and `applyAlignmentToSegments` errors surface as `ok:false`.
- **Direction asymmetry (verified 2026-04-26 smoke).** Electron's `UtilityProcess` IPC is not symmetric:
  - **Worker → main** (`child.on('message', cb)`): `cb` receives the payload directly.
  - **Main → worker** (`process.parentPort.on('message', cb)`): `cb` receives a `MessageEvent`-like wrapper `{ data, ports }`. The actual payload is at `event.data`.
  - The worker MUST unwrap `event.data` before reading `id` / `type` / `samples` / `text`. Failing to unwrap silently presents the wrapper as the message, with no payload fields visible — exactly the false-negative the smoke test caught.
  - Float32Array, ArrayBuffer, and Uint8Array all survive structured clone. Node `Buffer` survives as bytes but the prototype downgrades to `Uint8Array`; do not rely on Buffer-specific methods on the worker side.

## Lifecycle

1. App start: no worker.
2. First call to `forcedAlignSamples`: `ensureWorker()` forks. Worker boots Node, requires onnxruntime-node, awaits messages.
3. First `align` message: worker lazy-loads ONNX session (one-time ~2–5 s). If load throws, worker posts `{ok:false, error}` for that call and `process.exit(1)` — see Components §1.
4. Steady state: worker stays warm. Each align is ~1 s of inference.
5. Worker exits unexpectedly (crash, OOM, intentional `exit(1)` after session-load failure): main rejects pending, clears handle. Caller's try/catch falls back the current chunk.
6. Next align call: `ensureWorker()` re-forks, model reloads, processing continues. (If the failure was deterministic — e.g., corrupt model file — the next call hits the same error; surface it to the caller as a normal rejection rather than looping.)
7. App quit: utility process exits with parent automatically. (No explicit shutdown handshake required.)

## Error handling

| Scenario | Behavior |
|---|---|
| Worker crash (OOM, SIGTRAP, segfault) | `exit` listener rejects all pending (`worker exited`); current chunk falls back; next call re-forks |
| Worker throws inside `forcedAlignSamples` (non-fatal) | Worker posts `{ok:false, error}`; that call rejects; worker keeps serving next call |
| 30 s per-call timeout | That one Promise rejects; worker not killed. Repeated timeouts naturally drive fallback path |
| Window classified `kind:'skip'` | Never sent to worker; uses Whisper's original timestamps |

## Testing

- **New unit test:** `tests/main/forced-alignment-grouping.test.ts`
  - Multiple small segments fitting one `align` window.
  - Spanning multiple `align` windows at the cap boundary.
  - **Single segment longer than `maxWindowMs` → emitted as `kind:'skip'`.**
  - Skip window appearing between two `align` windows.
  - Empty input.
- **Existing tests** (`forced-alignment-viterbi`, `-apply`, `-audio-prep`) continue to pass — core alignment logic is untouched.
- **Manual E2E:** rerun the file containing the 131 s segment. Expect:
  - App survives.
  - Chunk containing the long segment logs `alignment.window.skip` for that window; remaining windows align normally.
  - On a deliberately wider crash repro (e.g., bypass the skip and force a crash), the log shows worker exit, the chunk falls back, the next chunk respawns the worker.

## Risks / verify-first items

1. **utilityProcess + native modules + ORT init.** Electron has historically had bugs around `utilityProcess` loading native addons; `require()` succeeding only proves the JS binding loaded, not that ORT's native init runs cleanly. **First implementation step (smoke test):**
   - (a) `require('onnxruntime-node')` — proves the `.node` binary `dlopen`s.
   - (b) `await ort.InferenceSession.create(modelPath)` against the real alignment model — proves ORT's full init path works inside utility process.
   - (c) `process.exit(0)`.
   Run this from the main process via `utilityProcess.fork(...)` and assert exit code 0. Do this **before** building IPC, the manager rewrite, or the windower change.
2. **asarUnpack in prod.** Dev runs from source tree where `.node` files are accessible. Production packaging must include onnxruntime-node in `asarUnpack` or the worker will fail to import. Verify with one `electron-builder` run before merging.
3. **Float32Array structured clone.** Confirm `postMessage` on `UtilityProcess` clones TypedArrays as TypedArrays (some IPC layers stringify everything). One small smoke test (send a Float32Array, echo back length) before wiring real inference.
4. **Worker path resolution dev vs prod (ASAR).** `path.join(__dirname, 'alignment-worker.cjs')` resolves to `out/main/alignment-worker.cjs` in dev and to a path inside `app.asar` in prod. `utilityProcess.fork` has had Electron-version-specific quirks running entry points from inside ASAR. The Risk #1 smoke test should be exercised in **both** an `electron-vite dev` run and a packaged build before declaring victory.

## Out of scope / deferred

- Circuit breaker on repeated crashes (defer; revisit if telemetry shows a problem).
- Concurrent windows (defer; current sequential behavior is fine).
- Renderer-side alignment progress UI changes (none required; status badge already exists).
