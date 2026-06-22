# Audio Enhancement Controls — Split into Independent Toggles

**Date:** 2026-04-26
**Branch:** `feat/precise-timestamp-alignment`
**Status:** Approved, pending implementation plan

## Background

The file-transcribe panel currently exposes audio enhancement as one dropdown with three preset modes:

| UI value     | DeepFilterNet denoise | ffmpeg loudnorm | `--atten-lim-db` |
| ------------ | --------------------- | --------------- | ---------------- |
| `off`        | skipped               | skipped         | –                |
| `mild`       | on                    | on              | 25               |
| `standard`   | on                    | on              | 100              |

Source: [file-transcription.ts:483-510](../../src/main/transcription/file-transcription.ts#L483-L510), [FileTranscribe.tsx:430-445](../../src/renderer/components/FileTranscribe.tsx#L430-L445).

This bundling has two problems for the developer (sole tester) iterating on transcription quality:

1. **No way to test the two stages in isolation.** "Denoise only, no loudnorm" and "loudnorm only, no denoise" are not reachable from the UI — useful when comparing whether loudnorm is helping or hurting on a given recording.
2. **No middle strength step.** Only 25 (mild) and 100 (standard) are reachable. The 25→100 jump is a big behavioural gap; a 60-ish setting is the obvious "indoor-ish but a bit ambient" point that's currently missing.

DeepFilterNet exposes other knobs (`--min-db-thresh`, `--pf`) via env vars (`VTP_DENOISE_MIN_DB`, `VTP_DENOISE_PF`) — those stay env-only. This spec only surfaces the two-stage split and the strength selector.

## Goals

- Replace the single `denoiseMode` dropdown with three explicit controls: a denoise on/off checkbox, a 3-step strength selector (weak / medium / strong), and a loudnorm on/off checkbox.
- Make denoise-only and loudnorm-only configurations reachable so each stage can be A/B-tested independently against the same input.
- Add a middle strength step at `--atten-lim-db 60`.
- Keep the default behaviour identical to today's `standard` mode (denoise ON @ strong, loudnorm ON), so opening the page and clicking "start" produces the same output as before.
- Preserve env-var overrides (`VTP_DENOISE_ATTEN_DB`, `VTP_DENOISE_MIN_DB`, `VTP_DENOISE_PF`) — they continue to override the per-call values.

## Non-goals

- Surfacing `--min-db-thresh` or `--pf` to the UI. Both stay env-var-only as today.
- Persistence across app restarts. Like every other option in this panel (`useLLMCorrection`, `keepAudio`), the new state is component-local React `useState` and resets on reload.
- Migrating any existing user preference. The previous `denoiseMode` was never persisted, so there is no migration surface.
- Auto-detecting which combination is best for a given recording. The point of this change is to make manual A/B comparison easy; auto-selection is out of scope.
- Changing the hallucination-suppression spec's "enhancement default ON" conclusion. The default for the new controls remains denoise + loudnorm both on, matching today's `standard`.

## Design

### Shared types ([src/shared/types.ts](../../src/shared/types.ts))

Remove `DenoiseMode`. Add:

```ts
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
  enhance: EnhanceOptions   // replaces denoiseMode
}
```

The three flags are grouped under `enhance` because they describe one feature with three knobs; flattening them to `FileTranscribeOptions` would make the IPC signature noisier without benefit.

### UI ([src/renderer/components/FileTranscribe.tsx](../../src/renderer/components/FileTranscribe.tsx))

Replace the dropdown block at lines 430-445 with three controls:

```
☑ 降噪 (DeepFilterNet)
   強度  [ 弱 25 ]  [ 中 60 ]  [● 強 100 ]      ← segmented buttons; row disabled when denoise OFF

☑ 音量正規化 (loudnorm)
```

State:

```tsx
const [enhanceDenoise, setEnhanceDenoise] = useState(true)
const [enhanceStrength, setEnhanceStrength] = useState<EnhanceStrength>('strong')
const [enhanceLoudnorm, setEnhanceLoudnorm] = useState(true)
```

These three pieces are passed individually to `IdlePanel` (matching the existing pattern of `useLLMCorrection` / `keepAudio`) and combined into `enhance: { denoise, denoiseStrength, loudnorm }` at the call to `enqueueMultiFileTranscription` in `start()`.

Default values match today's `standard`: denoise on + strong + loudnorm on. Opening the page and clicking start gives the same audio path as before.

When `enhanceDenoise === false`, the strength segmented control is rendered disabled (visually greyed, not removed) — keeps the layout stable when toggling the checkbox and signals that the value is currently irrelevant.

Strength control uses the same segmented-button pattern already used for the view-mode toggle ([FileTranscribe.tsx:618-628](../../src/renderer/components/FileTranscribe.tsx#L618-L628) `ToggleButton`), to stay visually consistent.

Help-text copy under the row(s):

- 降噪 checkbox: `關閉 = 跳過 DeepFilterNet。原始音訊（或經 loudnorm 處理後）直接送進辨識。`
- 強度: `弱 25：保留環境感（戶外、現場）  ·  中 60：日常室內折衷  ·  強 100：DeepFilter 預設，乾淨人聲。`
- loudnorm checkbox: `關閉 = 跳過音量正規化。降噪輸出（或原始音訊）直接送進辨識。`

### Caller wiring ([src/main/transcription/file-transcription.ts](../../src/main/transcription/file-transcription.ts))

Replace lines 483-510 (the `attenDbForMode` block):

```ts
const STRENGTH_TO_ATTEN_DB: Record<EnhanceStrength, number> = {
  weak: 25, medium: 60, strong: 100
}
const { denoise, denoiseStrength, loudnorm } = options.enhance
const attenDbForRun = denoise ? STRENGTH_TO_ATTEN_DB[denoiseStrength] : null
const shouldEnhance = denoise || loudnorm

let activeWavPath = decodedWavPath
let enhanceMs: number | null = null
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

Telemetry: `enhance.done` carries the full `enhance` triple (so logs distinguish "denoise-only at medium" from "both at medium" in post-hoc analysis) plus the resolved `attenDb`.

### Pipeline ([src/main/transcription/audio-enhancement.ts](../../src/main/transcription/audio-enhancement.ts))

Change `EnhanceAudioOptions` to drive the two stages independently:

```ts
export interface EnhanceAudioOptions {
  inputWavPath: string
  outputWavPath: string
  signal?: AbortSignal
  onProgress?: (stage: EnhanceStage, progress: number) => void
  /**
   * --atten-lim-db value to pass to DeepFilterNet. `null` skips the
   * denoise stage entirely. Always overridden by VTP_DENOISE_ATTEN_DB
   * env var when set.
   */
  attenDb: number | null
  /** When false, skip ffmpeg loudnorm. */
  runLoudnorm: boolean
}
```

`enhanceAudio` body becomes:

```
intermediatePath = inputWavPath

if attenDb !== null:
  emit progress('denoise', 0)
  run DeepFilter into intermediateDir
  intermediatePath = denoisedPath
  emit progress('denoise', 1)

if runLoudnorm:
  emit progress('loudnorm', 0)
  ffmpeg loudnorm intermediatePath → outputWavPath
  emit progress('loudnorm', 1)
else:
  fs.copyFileSync(intermediatePath → outputWavPath)
```

Defensive: if both `attenDb === null` and `runLoudnorm === false`, simply `fs.copyFileSync(inputWavPath → outputWavPath)`. Caller is expected not to invoke `enhanceAudio` in that case (`shouldEnhance` is false), so this path is just a safety belt — no error thrown.

The intermediate temp directory cleanup at [audio-enhancement.ts:85-91](../../src/main/transcription/audio-enhancement.ts#L85-L91) (`existsSync(denoisedPath) → unlinkSync`, then `rmdirSync(intermediateDir)`) needs no change: when denoise was skipped, `denoisedPath` was never created and `existsSync` returns false; when denoise ran, `denoisedPath` is always inside `intermediateDir` and distinct from the caller-provided `outputWavPath`, so unlinking it is always safe.

### Env-var override compatibility

The DeepFilter `tuning` block in `runDeepFilter` ([audio-enhancement.ts:122-137](../../src/main/transcription/audio-enhancement.ts#L122-L137)) is unchanged. `VTP_DENOISE_ATTEN_DB` continues to win over `attenDb`; `VTP_DENOISE_MIN_DB` and `VTP_DENOISE_PF` continue to apply when set. Existing precedence (env > per-call > upstream default) is preserved.

## Files touched

- `src/shared/types.ts` — replace `DenoiseMode` with `EnhanceStrength` + `EnhanceOptions`; update `FileTranscribeOptions`
- `src/renderer/components/FileTranscribe.tsx` — replace dropdown with checkbox + segmented strength + checkbox; rewire state and `IdlePanel` props
- `src/main/transcription/file-transcription.ts` — replace mode→attenDb mapping with strength→attenDb + per-stage flags; update telemetry payload
- `src/main/transcription/audio-enhancement.ts` — make denoise and loudnorm stages independently skippable

No test files touched (no existing tests reference `denoiseMode` or `enhanceAudio`).

## Testing

### Manual verification (primary)

After implementation, exercise all six meaningful combinations on the same source file and confirm each produces a result and the timing breakdown reflects the expected stages:

| denoise | strength | loudnorm | expected pipeline                        |
| ------- | -------- | -------- | ---------------------------------------- |
| ✓       | strong   | ✓        | DeepFilter @100 → loudnorm (today's default) |
| ✓       | medium   | ✓        | DeepFilter @60 → loudnorm                |
| ✓       | weak     | ✓        | DeepFilter @25 → loudnorm                |
| ✓       | strong   | ✗        | DeepFilter @100 only (output = denoised) |
| ✗       | (n/a)    | ✓        | loudnorm only (input = decoded WAV)      |
| ✗       | (n/a)    | ✗        | enhance step skipped entirely            |

Confirm in each case:
- The progress UI shows only the stages that actually ran (`denoise` and/or `loudnorm`).
- The `enhance.done` log payload carries the correct `enhance` triple and resolved `attenDb`.
- For "denoise off + loudnorm off", no `enhance.done` log fires (fast path skipped).

### Type / build

`npm run typecheck` passes (covers the type rename and call-site updates).

## Risks

- **Forgetting to update the `enhance.done` log consumer.** Telemetry payload shape changes from `{denoiseMode}` to `{enhance}`. Search confirms the log is producer-only (no consumer parses it back), so this is purely a forward-compatible payload change.
- **Stage progress timing.** Today the progress base offsets (0.08 for denoise, 0.10 for loudnorm) assume both stages run. When only one stage runs, the bar will jump less smoothly within the `enhancing` phase. Acceptable: enhancement is fast vs ASR, the visible imprecision is minor.
- **`fs.copyFileSync` in pipeline.** Adds a synchronous file copy on the loudnorm-skipped path. Acceptable for the file sizes involved (16 kHz mono PCM16 — a 1-hour file is ~115 MB, copy is sub-second on local SSD). Async `fs.promises.copyFile` is a trivial swap if it ever matters.
