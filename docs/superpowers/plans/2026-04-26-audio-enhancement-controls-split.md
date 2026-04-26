# Audio Enhancement Controls Split — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the bundled `denoiseMode` dropdown in the file-transcribe panel with three independent controls (denoise on/off + 3-step strength + loudnorm on/off) so each pipeline stage can be A/B-tested in the UI.

**Architecture:** The DeepFilterNet denoise stage and the ffmpeg loudnorm stage in `enhanceAudio` become independently skippable via two new fields on `EnhanceAudioOptions`. The shared `FileTranscribeOptions` swaps `denoiseMode` for an `enhance: EnhanceOptions` triple. The renderer drives the new triple from local React state and the caller in `file-transcription.ts` maps strength → `--atten-lim-db`.

**Tech Stack:** TypeScript, React (renderer), Electron main process, Vite (build / typecheck), DeepFilterNet (denoise binary), ffmpeg (loudnorm).

**Spec:** [docs/superpowers/specs/2026-04-26-audio-enhancement-controls-split-design.md](../specs/2026-04-26-audio-enhancement-controls-split-design.md)

---

## File structure

| Path | Role | Change shape |
| ---- | ---- | ------------ |
| `src/main/transcription/audio-enhancement.ts` | DeepFilter + loudnorm pipeline | Add `runLoudnorm` + `attenDb: null` semantic; restructure body to skip stages independently |
| `src/shared/types.ts` | Cross-process IPC types | Remove `DenoiseMode`; add `EnhanceStrength` + `EnhanceOptions`; replace `denoiseMode` field on `FileTranscribeOptions` with `enhance` |
| `src/main/transcription/file-transcription.ts` | Caller that drives the pipeline | Replace mode→attenDb mapping with strength→attenDb + per-stage flag wiring; update telemetry payload |
| `src/renderer/components/FileTranscribe.tsx` | UI | Replace `<select>` with checkbox + 3-button strength + checkbox; update options object |

`src/main/ipc.ts` and `src/preload/index.ts` import `FileTranscribeOptions` opaquely (pass-through, no field reads), so they need no source edits — they just pick up the new shape automatically once `types.ts` lands.

No tests reference `denoiseMode`, `DenoiseMode`, or `enhanceAudio`; no test file changes required by this plan.

---

## Task ordering rationale

Task 1 (`audio-enhancement.ts`) is **back-compatible**: `runLoudnorm` defaults to true and `attenDb` adopts a `number | null | undefined` shape where the existing caller's `number | null` payloads continue to behave exactly as today. So Task 1 can land alone with the codebase still type-checking and behaving identically.

Task 2 (types + caller + UI) is **atomic** — the type rename breaks all consumers in one shot, so all three files migrate together in a single commit.

Task 3 is manual verification.

---

## Task 1: Refactor `audio-enhancement.ts` pipeline (back-compat)

**Files:**
- Modify: `src/main/transcription/audio-enhancement.ts`

- [ ] **Step 1: Read the current file end-to-end**

Run: `cat src/main/transcription/audio-enhancement.ts`

Confirm: `EnhanceAudioOptions` lives at lines 10–22; `enhanceAudio` body at lines 58–92; `runDeepFilter` and `runLoudnorm` helpers below it.

- [ ] **Step 2: Add `copyFileSync` to the fs import**

Edit `src/main/transcription/audio-enhancement.ts` line 3.

Replace:

```ts
import { existsSync, mkdirSync, unlinkSync } from 'fs'
```

With:

```ts
import { copyFileSync, existsSync, mkdirSync, unlinkSync } from 'fs'
```

- [ ] **Step 3: Update `EnhanceAudioOptions`**

Replace lines 10–22 with:

```ts
export interface EnhanceAudioOptions {
  inputWavPath: string
  outputWavPath: string
  signal?: AbortSignal
  onProgress?: (stage: EnhanceStage, progress: number) => void
  /**
   * DeepFilterNet --atten-lim-db control:
   *   - number: pass as `-a <n>`. 25 = mild, 60 = medium, 100 = full denoise.
   *   - undefined: omit the flag (upstream default behaviour).
   *   - null: skip the DeepFilter denoise stage entirely.
   * Always overridden by VTP_DENOISE_ATTEN_DB env var when set.
   */
  attenDb?: number | null
  /**
   * When false, skip ffmpeg loudnorm (final output = denoised file, or
   * inputWavPath if denoise was also skipped). Default true.
   */
  runLoudnorm?: boolean
}
```

- [ ] **Step 4: Replace the `enhanceAudio` body with the per-stage version**

Replace lines 58–92 (`export async function enhanceAudio(...) { ... }`) with:

```ts
/**
 * Run DeepFilterNet denoise and/or ffmpeg loudnorm on a 16kHz mono WAV.
 * Either stage can be skipped independently; output is always written
 * to `outputWavPath` regardless of which stages ran.
 */
export async function enhanceAudio(opts: EnhanceAudioOptions): Promise<void> {
  const runDenoise = opts.attenDb !== null
  const runLoudnormStage = opts.runLoudnorm !== false  // default true
  const intermediateDir = join(app.getPath('temp'), `vtp-enhance-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)
  mkdirSync(intermediateDir, { recursive: true })
  const denoisedPath = join(intermediateDir, basename(opts.inputWavPath))

  try {
    // Path of the audio after each stage. Starts as the caller's input;
    // gets replaced with the denoised file if the denoise stage runs.
    let stagedPath = opts.inputWavPath

    if (runDenoise) {
      opts.onProgress?.('denoise', 0)
      await runDeepFilter({
        binary: resolveDeepFilterBinary(),
        inputWavPath: opts.inputWavPath,
        outputDir: intermediateDir,
        signal: opts.signal,
        // null is filtered above; pass number | undefined here.
        attenDb: opts.attenDb ?? undefined
      })
      if (!existsSync(denoisedPath)) {
        throw new Error('DeepFilterNet 未產生預期的輸出檔。')
      }
      stagedPath = denoisedPath
      opts.onProgress?.('denoise', 1)
    }

    if (runLoudnormStage) {
      opts.onProgress?.('loudnorm', 0)
      await runLoudnorm({
        binary: resolveFfmpegBinary(),
        inputWavPath: stagedPath,
        outputWavPath: opts.outputWavPath,
        signal: opts.signal
      })
      opts.onProgress?.('loudnorm', 1)
    } else {
      // Loudnorm skipped — final output is whatever stagedPath holds:
      //   - denoised intermediate (if denoise ran), or
      //   - the original input (if both stages skipped — defensive: caller
      //     is expected not to invoke us in that case).
      copyFileSync(stagedPath, opts.outputWavPath)
    }
  } finally {
    // denoisedPath only exists if denoise ran; existsSync guards the no-op case.
    // It is always inside intermediateDir, never the caller's outputWavPath,
    // so unlinking is safe regardless of which stages ran.
    try { if (existsSync(denoisedPath)) unlinkSync(denoisedPath) } catch { /* ignore */ }
    try {
      const { rmdirSync } = require('fs') as typeof import('fs')
      rmdirSync(intermediateDir)
    } catch { /* non-empty or already gone */ }
  }
}
```

- [ ] **Step 5: Run vitest to confirm nothing else broke**

Run: `npm test`

Expected: all tests pass (no test references `enhanceAudio`; this is just a smoke check).

- [ ] **Step 6: Run a build to typecheck end-to-end**

Run: `npm run build`

Expected: success. The existing caller in `file-transcription.ts` passes `attenDb: number | null` (computed by `attenDbForMode`) into our new `attenDb?: number | null` shape — fully assignable. No `runLoudnorm` is passed; default `true` preserves today's behaviour.

- [ ] **Step 7: Commit**

```bash
git add src/main/transcription/audio-enhancement.ts
git commit -m "$(cat <<'EOF'
refactor(enhance): make denoise and loudnorm stages independently skippable

attenDb=null now skips DeepFilter; runLoudnorm=false skips ffmpeg loudnorm.
Defaults preserve existing caller behaviour. Output file is always written.
EOF
)"
```

---

## Task 2: Migrate types + caller + UI to `enhance: EnhanceOptions`

This is one atomic commit — the type rename breaks both the renderer and the caller simultaneously, and they must move together to keep the build green.

**Files:**
- Modify: `src/shared/types.ts`
- Modify: `src/main/transcription/file-transcription.ts`
- Modify: `src/renderer/components/FileTranscribe.tsx`

- [ ] **Step 1: Update `src/shared/types.ts`**

Replace lines 110–126 (the `DenoiseMode` block + `FileTranscribeOptions`) with:

```ts
/**
 * Audio enhancement controls. Two pipeline stages can be toggled
 * independently:
 *   - DeepFilterNet denoise (with strength selector)
 *   - ffmpeg loudnorm (binary on/off)
 * Both off = raw decoded WAV goes straight to ASR.
 */
export type EnhanceStrength = 'weak' | 'medium' | 'strong'

export interface EnhanceOptions {
  denoise: boolean
  /** Ignored when denoise === false. */
  denoiseStrength: EnhanceStrength
  loudnorm: boolean
}

export interface FileTranscribeOptions {
  outputFormat: FileTranscribeOutputFormat
  useLLMCorrection: boolean
  keepAudio: boolean
  enhance: EnhanceOptions
}
```

- [ ] **Step 2: Update `src/main/transcription/file-transcription.ts` imports**

Replace the type import block at lines 5–17:

```ts
import type {
  AppSettingsData,
  FileTranscribeActiveJob,
  FileTranscribeOptions,
  FileTranscribeProgress,
  FileTranscribeStage,
  FileTranscriptionRecord,
  FileTranscribeQueueStatus,
  QueuedFileItem,
  QueuedFileStatus,
  TranscriptSegment,
  TranscriptParagraph
} from '../../shared/types'
```

With (added `EnhanceStrength`):

```ts
import type {
  AppSettingsData,
  EnhanceStrength,
  FileTranscribeActiveJob,
  FileTranscribeOptions,
  FileTranscribeProgress,
  FileTranscribeStage,
  FileTranscriptionRecord,
  FileTranscribeQueueStatus,
  QueuedFileItem,
  QueuedFileStatus,
  TranscriptSegment,
  TranscriptParagraph
} from '../../shared/types'
```

- [ ] **Step 3: Replace the enhance block in `file-transcription.ts`**

Replace lines 478–520 (`// 1.5) Optional audio enhancement ...` down through the closing `}` of the `if (attenDbForMode !== null) {...}` block) with:

```ts
    // 1.5) Optional audio enhancement: DeepFilterNet denoise + loudnorm.
    //      Each stage is independently togglable from the UI; if both are
    //      off, the whole step is skipped. Failures here are soft — log
    //      and fall back to the original WAV so a busted enhancement step
    //      never breaks transcription.
    let activeWavPath = decodedWavPath
    let enhanceMs: number | null = null
    const STRENGTH_TO_ATTEN_DB: Record<EnhanceStrength, number> = {
      weak: 25, medium: 60, strong: 100
    }
    const { denoise, denoiseStrength, loudnorm } = options.enhance
    const attenDbForRun: number | null = denoise ? STRENGTH_TO_ATTEN_DB[denoiseStrength] : null
    const shouldEnhance = denoise || loudnorm

    if (shouldEnhance) {
      const enhanceStart = Date.now()
      const enhancedPath = join(tempDir, 'audio-enhanced.wav')
      try {
        emitStage('enhancing', { progress: 0.08, message: '音訊增強中...' })
        await enhanceAudio({
          inputWavPath: decodedWavPath,
          outputWavPath: enhancedPath,
          signal,
          attenDb: attenDbForRun,
          runLoudnorm: loudnorm,
          onProgress: (stage, p) => {
            const base = stage === 'denoise' ? 0.08 : 0.10
            emitStage('enhancing', {
              progress: base + p * 0.01,
              message: stage === 'denoise' ? '降噪中...' : '音量正規化中...'
            })
          }
        })
        activeWavPath = enhancedPath
        enhanceMs = Date.now() - enhanceStart
        fileTranscribeLog('enhance.done', {
          jobId, enhanceMs,
          enhance: options.enhance,
          attenDb: attenDbForRun
        })
      } catch (error) {
        if (signal.aborted) {
          emitStage('cancelled', { progress: 0, message: '已取消' })
          this.cleanupTemp(tempDir)
          return
        }
        fileTranscribeLog('enhance.fallback', error instanceof Error ? error : new Error(String(error)))
        // soft fallback: continue with original decoded WAV
      }
    }
```

- [ ] **Step 4: Update `FileTranscribe.tsx` imports**

Replace lines 2–8:

```ts
import type {
  DenoiseMode,
  FileTranscribeOptions,
  FileTranscribeProgress,
  FileTranscriptionRecord,
  QueuedFileItem
} from '../../shared/types'
```

With:

```ts
import type {
  EnhanceStrength,
  FileTranscribeOptions,
  FileTranscribeProgress,
  FileTranscriptionRecord,
  QueuedFileItem
} from '../../shared/types'
```

- [ ] **Step 5: Replace the `denoiseMode` state declaration**

In `FileTranscribe.tsx`, replace line 22:

```tsx
  const [denoiseMode, setDenoiseMode] = useState<DenoiseMode>('standard')
```

With three lines:

```tsx
  const [enhanceDenoise, setEnhanceDenoise] = useState(true)
  const [enhanceStrength, setEnhanceStrength] = useState<EnhanceStrength>('strong')
  const [enhanceLoudnorm, setEnhanceLoudnorm] = useState(true)
```

- [ ] **Step 6: Update the options object built in `start()`**

Replace lines 186–198 (the `start` callback's options-object literal + the `useCallback` deps array). Locate this block:

```tsx
      const options: FileTranscribeOptions = {
        outputFormat: 'timestamped',
        useLLMCorrection,
        keepAudio,
        denoiseMode
      }
      await window.api.enqueueMultiFileTranscription(selectedFiles, options)
      setSelectedFiles([])
      toast(`已加入 ${selectedFiles.length} 個檔案到佇列`, 'success')
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error')
    }
  }, [selectedFiles, useLLMCorrection, keepAudio, denoiseMode, resetProgress, toast])
```

And replace with:

```tsx
      const options: FileTranscribeOptions = {
        outputFormat: 'timestamped',
        useLLMCorrection,
        keepAudio,
        enhance: {
          denoise: enhanceDenoise,
          denoiseStrength: enhanceStrength,
          loudnorm: enhanceLoudnorm
        }
      }
      await window.api.enqueueMultiFileTranscription(selectedFiles, options)
      setSelectedFiles([])
      toast(`已加入 ${selectedFiles.length} 個檔案到佇列`, 'success')
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error')
    }
  }, [selectedFiles, useLLMCorrection, keepAudio, enhanceDenoise, enhanceStrength, enhanceLoudnorm, resetProgress, toast])
```

- [ ] **Step 7: Update the `IdlePanel` invocation**

In `FileTranscribe.tsx`, locate lines 256–269 (`<IdlePanel ... />`):

```tsx
      <IdlePanel
        selectedFiles={selectedFiles}
        denoiseMode={denoiseMode}
        onDenoiseMode={setDenoiseMode}
        useLLMCorrection={useLLMCorrection}
        onUseLLMCorrection={setUseLLMCorrection}
        keepAudio={keepAudio}
        onKeepAudio={setKeepAudio}
        onPick={pickFile}
        onClear={() => setSelectedFiles([])}
        onRemoveFile={removeSelectedFile}
        onDrop={onDrop}
        onStart={start}
      />
```

Replace with:

```tsx
      <IdlePanel
        selectedFiles={selectedFiles}
        enhanceDenoise={enhanceDenoise}
        onEnhanceDenoise={setEnhanceDenoise}
        enhanceStrength={enhanceStrength}
        onEnhanceStrength={setEnhanceStrength}
        enhanceLoudnorm={enhanceLoudnorm}
        onEnhanceLoudnorm={setEnhanceLoudnorm}
        useLLMCorrection={useLLMCorrection}
        onUseLLMCorrection={setUseLLMCorrection}
        keepAudio={keepAudio}
        onKeepAudio={setKeepAudio}
        onPick={pickFile}
        onClear={() => setSelectedFiles([])}
        onRemoveFile={removeSelectedFile}
        onDrop={onDrop}
        onStart={start}
      />
```

- [ ] **Step 8: Update the `IdlePanel` props type**

In `FileTranscribe.tsx`, locate the `IdlePanel` function signature at lines 352–365:

```tsx
function IdlePanel(props: {
  selectedFiles: SelectedFile[]
  denoiseMode: DenoiseMode
  onDenoiseMode: (v: DenoiseMode) => void
  useLLMCorrection: boolean
  onUseLLMCorrection: (v: boolean) => void
  keepAudio: boolean
  onKeepAudio: (v: boolean) => void
  onPick: () => void
  onClear: () => void
  onRemoveFile: (idx: number) => void
  onDrop: (e: React.DragEvent) => void
  onStart: () => void
}) {
```

Replace with:

```tsx
function IdlePanel(props: {
  selectedFiles: SelectedFile[]
  enhanceDenoise: boolean
  onEnhanceDenoise: (v: boolean) => void
  enhanceStrength: EnhanceStrength
  onEnhanceStrength: (v: EnhanceStrength) => void
  enhanceLoudnorm: boolean
  onEnhanceLoudnorm: (v: boolean) => void
  useLLMCorrection: boolean
  onUseLLMCorrection: (v: boolean) => void
  keepAudio: boolean
  onKeepAudio: (v: boolean) => void
  onPick: () => void
  onClear: () => void
  onRemoveFile: (idx: number) => void
  onDrop: (e: React.DragEvent) => void
  onStart: () => void
}) {
```

- [ ] **Step 9: Replace the `<select>` block with the new controls**

In `FileTranscribe.tsx`, locate the audio-enhancement label block at lines 429–445:

```tsx
        <label className="flex items-center gap-3">
          <span className="text-sm font-medium text-slate-700 shrink-0">音訊增強</span>
          <select
            value={props.denoiseMode}
            onChange={e => props.onDenoiseMode(e.target.value as DenoiseMode)}
            className="text-sm border border-slate-200 rounded px-2 py-1 bg-white cursor-pointer"
          >
            <option value="standard">標準（預設）</option>
            <option value="mild">弱（戶外建議）</option>
            <option value="off">關閉</option>
          </select>
          <span className="text-xs text-slate-500">
            {props.denoiseMode === 'standard' && '完整降噪 + 音量正規化，適合多數室內錄音'}
            {props.denoiseMode === 'mild' && '輕度降噪，保留環境感；適合戶外、現場、有風聲'}
            {props.denoiseMode === 'off' && '不做任何處理，原始音訊直接送進辨識'}
          </span>
        </label>
```

Replace with the three-row block:

```tsx
        <div className="space-y-2">
          <label className="flex items-center gap-3 cursor-pointer">
            <input
              type="checkbox"
              checked={props.enhanceDenoise}
              onChange={e => props.onEnhanceDenoise(e.target.checked)}
              className="w-4 h-4"
            />
            <span className="text-sm font-medium text-slate-700">
              降噪 (DeepFilterNet)
              <span className="text-xs text-slate-500 ml-2">關閉則跳過 DeepFilter</span>
            </span>
          </label>

          <div className="flex items-center gap-3 pl-7">
            <span className="text-xs text-slate-500 shrink-0">強度</span>
            <div className="inline-flex bg-slate-100 rounded-lg p-0.5">
              {(['weak', 'medium', 'strong'] as const).map(s => (
                <ToggleButton
                  key={s}
                  active={props.enhanceStrength === s}
                  disabled={!props.enhanceDenoise}
                  onClick={() => props.onEnhanceStrength(s)}
                >
                  {s === 'weak' ? '弱 25' : s === 'medium' ? '中 60' : '強 100'}
                </ToggleButton>
              ))}
            </div>
            <span className="text-xs text-slate-500">
              {props.enhanceStrength === 'weak' && '保留環境感（戶外、現場）'}
              {props.enhanceStrength === 'medium' && '日常室內折衷'}
              {props.enhanceStrength === 'strong' && 'DeepFilter 預設，乾淨人聲'}
            </span>
          </div>

          <label className="flex items-center gap-3 cursor-pointer">
            <input
              type="checkbox"
              checked={props.enhanceLoudnorm}
              onChange={e => props.onEnhanceLoudnorm(e.target.checked)}
              className="w-4 h-4"
            />
            <span className="text-sm font-medium text-slate-700">
              音量正規化 (loudnorm)
              <span className="text-xs text-slate-500 ml-2">關閉則跳過 ffmpeg loudnorm</span>
            </span>
          </label>
        </div>
```

- [ ] **Step 10: Extend `ToggleButton` to support `disabled`**

In `FileTranscribe.tsx`, locate the `ToggleButton` definition at lines 618–629:

```tsx
function ToggleButton(props: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      onClick={props.onClick}
      className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
        props.active ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500'
      }`}
    >
      {props.children}
    </button>
  )
}
```

Replace with:

```tsx
function ToggleButton(props: { active: boolean; onClick: () => void; disabled?: boolean; children: React.ReactNode }) {
  const stateClass = props.disabled
    ? 'text-slate-300 cursor-not-allowed'
    : props.active
      ? 'bg-white text-slate-900 shadow-sm cursor-pointer'
      : 'text-slate-500 cursor-pointer'
  return (
    <button
      onClick={props.onClick}
      disabled={props.disabled}
      className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors ${stateClass}`}
    >
      {props.children}
    </button>
  )
}
```

The two existing in-app callers of `ToggleButton` (the view-mode toggle at lines 800–810) don't pass `disabled`, so they keep their existing behaviour (`disabled` is undefined → falsy → unchanged styling).

- [ ] **Step 11: Run vitest**

Run: `npm test`

Expected: all tests pass. (No tests reference `denoiseMode`/`DenoiseMode`/`enhance`; this is a smoke check that the type rename didn't accidentally break a typed test fixture.)

- [ ] **Step 12: Run a full build**

Run: `npm run build`

Expected: success. Confirms types align across renderer, preload, ipc, and main process.

If `npm run build` fails with a `denoiseMode` reference, find the offender:

```bash
grep -rn "denoiseMode\|DenoiseMode" src/ tests/ 2>/dev/null
```

There should be zero hits after this task lands.

- [ ] **Step 13: Commit**

```bash
git add src/shared/types.ts src/main/transcription/file-transcription.ts src/renderer/components/FileTranscribe.tsx
git commit -m "$(cat <<'EOF'
feat(ui): split audio enhancement into denoise+strength+loudnorm controls

Replaces the 3-mode dropdown with three independent toggles so each pipeline
stage can be A/B-tested. Strength selector maps weak/medium/strong to
DeepFilter --atten-lim-db 25/60/100. Defaults preserve today's "standard"
behaviour (denoise on @ strong + loudnorm on).
EOF
)"
```

---

## Task 3: Manual verification matrix

This task has no code changes — it is the spec's required smoke pass against the running app, exercising every reachable combination of the new controls.

**Files:** none

- [ ] **Step 1: Start the dev server**

Run: `npm run dev`

Expected: Electron window opens; navigate to the 檔案轉錄 (file-transcribe) panel.

- [ ] **Step 2: Confirm the new UI shape**

Look at the options block under the file picker. Verify:

- A "降噪 (DeepFilterNet)" checkbox is present and **checked by default**.
- Underneath it, three buttons "弱 25 / 中 60 / 強 100" with **強 highlighted** by default.
- A "音量正規化 (loudnorm)" checkbox is present and **checked by default**.
- The old "音訊增強 / 標準・弱・關閉" `<select>` is gone.

- [ ] **Step 3: Confirm strength row disables when denoise is off**

Click the 降噪 checkbox to uncheck it. The three strength buttons should grey out and become unclickable. Re-check 降噪; the buttons regain colour and the previously-active selection remains highlighted.

- [ ] **Step 4: Pick a short test audio file (10–30 s)**

Click the dropzone, pick any short file. Keep the file handy — you'll re-run it across configurations.

- [ ] **Step 5: Run the full matrix**

For each row of the table below, set the controls accordingly, click 開始轉錄, wait for completion, and verify the expected progress messages appeared in order. After each run, check the job's TimingBadge tooltip for an "音訊增強" entry that's present (or absent) per the table.

| denoise | strength | loudnorm | progress messages | 音訊增強 timing entry |
| ------- | -------- | -------- | ----------------- | --------------------- |
| ✓ | strong | ✓ | 降噪中... → 音量正規化中... | present |
| ✓ | medium | ✓ | 降噪中... → 音量正規化中... | present |
| ✓ | weak | ✓ | 降噪中... → 音量正規化中... | present |
| ✓ | strong | ✗ | 降噪中... only | present |
| ✗ | (n/a) | ✓ | 音量正規化中... only | present |
| ✗ | (n/a) | ✗ | (skipped, no enhance message) | absent |

- [ ] **Step 6: Inspect main-process logs for one run from each stage-skip case**

Tail the dev server output (or open the dev tools "Output" view if logs are routed there) and confirm the `enhance.done` JSON log appears with the right shape on the four cases where `shouldEnhance === true`. Look for entries shaped like:

```json
{ "tag": "enhance.done", "jobId": "...", "enhanceMs": 1234, "enhance": { "denoise": true, "denoiseStrength": "medium", "loudnorm": true }, "attenDb": 60 }
```

For "denoise on, loudnorm off":
```json
{ "tag": "enhance.done", ..., "enhance": { "denoise": true, "denoiseStrength": "strong", "loudnorm": false }, "attenDb": 100 }
```

For "denoise off, loudnorm on":
```json
{ "tag": "enhance.done", ..., "enhance": { "denoise": false, "denoiseStrength": "strong", "loudnorm": true }, "attenDb": null }
```

(`denoiseStrength` will be whatever was set in the UI even when `denoise === false`; the caller maps to `attenDb: null` regardless of strength when denoise is off — that's correct.)

For "both off": no `enhance.done` log should fire (the `if (shouldEnhance)` block is skipped entirely).

- [ ] **Step 7: Confirm a "denoise off + loudnorm off" run still produces a transcript**

This case skips the entire enhance step. The transcription should complete and produce a record exactly as if `denoiseMode === 'off'` did before this change.

- [ ] **Step 8: Stop the dev server**

Ctrl-C the `npm run dev` process.

- [ ] **Step 9: No commit needed**

Verification produces no code changes. If any cleanup edits are needed (e.g. a copy tweak you noticed), commit them as a separate `chore(ui): ...` patch.

---

## Spec coverage checklist

Cross-reference against [the design doc](../specs/2026-04-26-audio-enhancement-controls-split-design.md):

- **Goals → "Replace dropdown with three controls"** → Task 2 step 9 (UI block) + step 5 (state).
- **Goals → "Reachable denoise-only and loudnorm-only configurations"** → Task 1 (pipeline) + Task 2 step 3 (caller flag wiring); verified by Task 3 matrix rows 4 and 5.
- **Goals → "Middle strength step at --atten-lim-db 60"** → Task 2 step 3 (`STRENGTH_TO_ATTEN_DB.medium = 60`).
- **Goals → "Default = today's standard"** → Task 2 step 5 (`useState(true)`, `'strong'`, `useState(true)`).
- **Goals → "Env var overrides preserved"** → Task 1 leaves `runDeepFilter` tuning block unchanged; the existing env-var precedence (`VTP_DENOISE_ATTEN_DB` etc.) still wins.
- **Non-goals → no `--min-db-thresh`/`--pf` UI** → no UI control added for these.
- **Non-goals → no persistence** → state is `useState`-local, no settings save.
- **Non-goals → no migration** → no migration code anywhere.
- **Design → shared types** → Task 2 step 1.
- **Design → UI segmented strength + disabled state** → Task 2 step 9 + step 10 (`ToggleButton.disabled`).
- **Design → caller wiring + telemetry** → Task 2 step 3.
- **Design → pipeline per-stage skippable** → Task 1 step 4.
- **Design → cleanup unchanged (denoised file safe to unlink)** → Task 1 step 4 finally block + comment.
- **Testing → manual matrix** → Task 3 step 5.
- **Testing → typecheck/build** → Task 1 step 6 + Task 2 step 12.

No spec section is unaddressed.
