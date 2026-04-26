import { app } from 'electron'
import { spawn } from 'child_process'
import { copyFileSync, existsSync, mkdirSync, unlinkSync } from 'fs'
import { basename, join } from 'path'
import { getBinaryPathCandidates } from '../runtime-paths'
import { resolveFfmpegBinary, FILE_TRANSCRIBE_SAMPLE_RATE } from './media-decode'

export type EnhanceStage = 'denoise' | 'loudnorm'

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

export function resolveDeepFilterBinary(): string {
  const ext = process.platform === 'win32' ? '.exe' : ''
  const dirName =
    process.platform === 'darwin' ? 'deepfilternet-darwin-arm64'
    : process.platform === 'win32' ? 'deepfilternet-win32'
    : 'deepfilternet-linux-x64'
  // electron-builder copies vendor/<dirName>/ to <resources>/deepfilter/.
  const candidates = [
    ...getBinaryPathCandidates(`deepfilter/deep-filter${ext}`, {
      appPath: app.getAppPath(),
      baseDir: __dirname,
      cwd: process.cwd(),
      isPackaged: app.isPackaged,
      resourcesPath: process.resourcesPath
    }),
    ...getBinaryPathCandidates(`vendor/${dirName}/deep-filter${ext}`, {
      appPath: app.getAppPath(),
      baseDir: __dirname,
      cwd: process.cwd(),
      isPackaged: app.isPackaged,
      resourcesPath: process.resourcesPath
    })
  ]
  const binary = candidates.find(c => existsSync(c))
  if (!binary) {
    throw new Error('找不到 DeepFilterNet 執行檔（deep-filter）。')
  }
  return binary
}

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

interface DeepFilterRunOpts {
  binary: string
  inputWavPath: string
  outputDir: string
  signal?: AbortSignal
  attenDb?: number
}

function runDeepFilter(opts: DeepFilterRunOpts): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    // deep-filter writes <outputDir>/<basename(input)>; suffixing only happens
    // when output dir == input dir, which we never do.
    //
    // Optional per-run tuning via env vars (unset = upstream defaults):
    //   VTP_DENOISE_ATTEN_DB=N  → -a N            (0 = bypass, 100 = full
    //                                              denoise, default 100)
    //                                              Lower values preserve more
    //                                              of the original signal —
    //                                              useful for outdoor
    //                                              recordings where wind /
    //                                              ambient is best left intact.
    //   VTP_DENOISE_MIN_DB=N    → --min-db-thresh N (default -15; raising it,
    //                                              e.g. -10, skips the DNN
    //                                              for quiet sections so
    //                                              ambient passes through.)
    //   VTP_DENOISE_PF=1        → --pf            (extra post-filter cleanup;
    //                                              can over-process — default
    //                                              off.)
    const tuning: string[] = []
    // Env var beats per-call attenDb beats upstream default. Documented this
    // way so power users can pin a value across runs without UI roundtrips.
    const envAtten = process.env.VTP_DENOISE_ATTEN_DB
    if (envAtten && /^-?\d+(\.\d+)?$/.test(envAtten)) {
      tuning.push('-a', envAtten)
    } else if (typeof opts.attenDb === 'number' && Number.isFinite(opts.attenDb)) {
      tuning.push('-a', String(opts.attenDb))
    }
    const minDb = process.env.VTP_DENOISE_MIN_DB
    if (minDb && /^-?\d+(\.\d+)?$/.test(minDb)) {
      tuning.push('--min-db-thresh', minDb)
    }
    if (process.env.VTP_DENOISE_PF === '1') {
      tuning.push('--pf')
    }
    const args = [...tuning, '-o', opts.outputDir, opts.inputWavPath]

    if (tuning.length > 0) {
      console.log('[deep-filter] tuning:', tuning.join(' '))
    }

    const child = spawn(opts.binary, args, { stdio: ['ignore', 'ignore', 'pipe'] })

    let stderrTail = ''
    const onAbort = (): void => {
      try { child.kill('SIGKILL') } catch { /* ignore */ }
    }
    if (opts.signal) {
      if (opts.signal.aborted) onAbort()
      else opts.signal.addEventListener('abort', onAbort, { once: true })
    }

    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      stderrTail = (stderrTail + chunk).slice(-2000)
    })

    child.on('error', error => {
      if (opts.signal) opts.signal.removeEventListener('abort', onAbort)
      reject(error)
    })

    child.on('close', code => {
      if (opts.signal) opts.signal.removeEventListener('abort', onAbort)
      if (opts.signal?.aborted) {
        reject(new Error('cancelled'))
        return
      }
      if (code !== 0) {
        const detail = stderrTail.trim()
        reject(new Error(detail ? `deep-filter 失敗：${detail}` : `deep-filter 失敗 (exit ${code})`))
        return
      }
      resolve()
    })
  })
}

interface LoudnormRunOpts {
  binary: string
  inputWavPath: string
  outputWavPath: string
  signal?: AbortSignal
}

function runLoudnorm(opts: LoudnormRunOpts): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const args = [
      '-hide_banner',
      '-loglevel', 'error',
      '-y',
      '-i', opts.inputWavPath,
      '-af', 'loudnorm=I=-16:LRA=11:TP=-1.5',
      '-ac', '1',
      '-ar', String(FILE_TRANSCRIBE_SAMPLE_RATE),
      '-f', 'wav',
      opts.outputWavPath
    ]
    const child = spawn(opts.binary, args, { stdio: ['ignore', 'ignore', 'pipe'] })

    let stderrTail = ''
    const onAbort = (): void => {
      try { child.kill('SIGKILL') } catch { /* ignore */ }
    }
    if (opts.signal) {
      if (opts.signal.aborted) onAbort()
      else opts.signal.addEventListener('abort', onAbort, { once: true })
    }

    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      stderrTail = (stderrTail + chunk).slice(-2000)
    })

    child.on('error', error => {
      if (opts.signal) opts.signal.removeEventListener('abort', onAbort)
      reject(error)
    })

    child.on('close', code => {
      if (opts.signal) opts.signal.removeEventListener('abort', onAbort)
      if (opts.signal?.aborted) {
        reject(new Error('cancelled'))
        return
      }
      if (code !== 0) {
        const detail = stderrTail.trim()
        reject(new Error(detail ? `ffmpeg loudnorm 失敗：${detail}` : `ffmpeg loudnorm 失敗 (exit ${code})`))
        return
      }
      resolve()
    })
  })
}
