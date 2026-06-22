import { app } from 'electron'
import { join } from 'path'
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync } from 'fs'
import { writeFile } from 'fs/promises'
import { execFile, spawn } from 'child_process'
import { Readable, Transform } from 'stream'
import { pipeline } from 'stream/promises'
import * as OpenCC from 'opencc-js'
import type { TranscriptSegment, WhisperComputeType, WhisperModelName, WhisperModelStatusItem } from '../../shared/types'
import { WHISPER_MODEL_FILE_BY_NAME, WHISPER_MODEL_URL_BY_NAME, WHISPER_MODELS } from '../../shared/whisper-models'
import { getBinaryPathCandidates } from '../runtime-paths'
import { resolveWhisperBinary, type ResolvedWhisperBinary } from './whisper-runtime'

const s2tConverter = OpenCC.Converter({ from: 'cn', to: 'tw' })

const FALLBACK_MODEL_CANDIDATE_FILES = [
  'ggml-model.bin',
  'ggml-base.bin',
  'ggml-base.en.bin',
  'ggml-small.bin',
  'ggml-small.en.bin',
  'ggml-medium.bin',
  'ggml-medium.en.bin',
  'ggml-large-v3-turbo.bin',
  'ggml-large-v3.bin',
  'ggml-large-v2.bin',
  'ggml-large-v1.bin',
  'ggml-large.bin',
  'ggml-tiny.bin',
  'ggml-tiny.en.bin'
]

export class WhisperManager {
  private modelPath: string | null = null

  getDefaultModelDir(): string {
    const dir = join(app.getPath('userData'), 'models')
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    return dir
  }

  resolveModelDirectory(customFolder?: string, createIfMissing = false): string {
    const customDir = customFolder?.trim()
    const dir = customDir ? customDir : this.getDefaultModelDir()
    if (createIfMissing && !existsSync(dir)) {
      mkdirSync(dir, { recursive: true })
    }
    return dir
  }

  getManagedModelPath(model: WhisperModelName, customFolder?: string): string {
    return join(this.resolveModelDirectory(customFolder), WHISPER_MODEL_FILE_BY_NAME[model])
  }

  getManagedModelStatuses(customFolder?: string): WhisperModelStatusItem[] {
    return WHISPER_MODELS.map(model => ({
      name: model.name,
      downloaded: this.isManagedModelDownloaded(model.name, customFolder),
      fileName: model.fileName,
      bytes: this.getManagedModelSize(model.name, customFolder)
    }))
  }

  getDownloadedManagedModels(customFolder?: string): WhisperModelName[] {
    return WHISPER_MODELS
      .map(model => model.name)
      .filter(modelName => this.isManagedModelDownloaded(modelName, customFolder))
  }

  isManagedModelDownloaded(model: WhisperModelName, customFolder?: string): boolean {
    const filePath = this.getManagedModelPath(model, customFolder)
    if (!existsSync(filePath)) return false
    try {
      return statSync(filePath).size > 0
    } catch {
      return false
    }
  }

  async downloadManagedModel(
    model: WhisperModelName,
    customFolder?: string,
    onProgress?: (progress: number) => void
  ): Promise<void> {
    const dir = this.resolveModelDirectory(customFolder, true)
    const destination = join(dir, WHISPER_MODEL_FILE_BY_NAME[model])
    if (this.isManagedModelDownloaded(model, customFolder)) {
      onProgress?.(100)
      return
    }

    const tempPath = `${destination}.part-${Date.now()}`

    try {
      const response = await fetch(WHISPER_MODEL_URL_BY_NAME[model], { redirect: 'follow' })
      if (!response.ok || !response.body) {
        throw new Error(`模型下載失敗 (HTTP ${response.status})`)
      }

      const total = Number(response.headers.get('content-length') ?? '0')
      let received = 0
      onProgress?.(0)

      const progressTap = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          received += chunk.length
          if (total > 0) {
            onProgress?.(Math.max(1, Math.min(99, Math.round((received / total) * 100))))
          }
          callback(null, chunk)
        }
      })

      await pipeline(
        Readable.fromWeb(response.body as any),
        progressTap,
        createWriteStream(tempPath)
      )

      if (existsSync(destination)) {
        unlinkSync(destination)
      }
      renameSync(tempPath, destination)
      onProgress?.(100)
    } catch (error) {
      try {
        if (existsSync(tempPath)) unlinkSync(tempPath)
      } catch {
        // Ignore temp cleanup errors
      }
      throw error
    }
  }

  deleteManagedModel(model: WhisperModelName, customFolder?: string): void {
    const filePath = this.getManagedModelPath(model, customFolder)
    if (!existsSync(filePath)) return
    unlinkSync(filePath)
  }

  private findModelInFolder(folderPath: string, preferredModel: WhisperModelName): string | null {
    const preferredFilename = WHISPER_MODEL_FILE_BY_NAME[preferredModel]
    const preferredPath = join(folderPath, preferredFilename)
    if (existsSync(preferredPath)) return preferredPath

    for (const filename of FALLBACK_MODEL_CANDIDATE_FILES) {
      const candidate = join(folderPath, filename)
      if (existsSync(candidate)) return candidate
    }

    try {
      const fallback = readdirSync(folderPath).find(name => /^ggml-.*\.bin$/i.test(name))
      if (fallback) return join(folderPath, fallback)
    } catch {
      // Ignore missing/inaccessible folder and fall through.
    }

    return null
  }

  getModelPath(customFolder?: string, preferredModel: WhisperModelName = 'small'): string | null {
    if (customFolder) {
      const customModelPath = this.findModelInFolder(customFolder, preferredModel)
      if (customModelPath) return customModelPath
    }

    const defaultModelPath = this.findModelInFolder(this.getDefaultModelDir(), preferredModel)
    if (defaultModelPath) return defaultModelPath
    return null
  }

  requireModelPath(customFolder?: string, preferredModel: WhisperModelName = 'small'): string {
    const modelPath = this.getModelPath(customFolder, preferredModel)
    if (modelPath) return modelPath

    const defaultDir = this.getDefaultModelDir()
    throw new Error(
      `找不到 ${preferredModel} 模型。請放入 ${WHISPER_MODEL_FILE_BY_NAME[preferredModel]} 到：${defaultDir}`
    )
  }

  isModelDownloaded(customFolder?: string, preferredModel: WhisperModelName = 'small'): boolean {
    return this.getModelPath(customFolder, preferredModel) !== null
  }

  async loadModel(customFolder?: string, preferredModel: WhisperModelName = 'small'): Promise<void> {
    this.modelPath = this.requireModelPath(customFolder, preferredModel)
  }

  async transcribe(
    samples: Float32Array,
    inputSampleRateHz = 16000,
    whisperComputeType: WhisperComputeType = 'cpu'
  ): Promise<string> {
    if (!this.modelPath) {
      throw new Error('Model not loaded')
    }

    // whisper.cpp expects a WAV file path, so we write a temp file.
    const normalizedRate = Number.isFinite(inputSampleRateHz) && inputSampleRateHz > 0
      ? Math.round(inputSampleRateHz)
      : 16000
    const processed = normalizedRate === 16000
      ? samples
      : this.resampleLinear(samples, normalizedRate, 16000)

    const tempPath = join(app.getPath('temp'), `vtp-${Date.now()}.wav`)
    await writeFile(tempPath, this.float32ToWav(processed, 16000))

    try {
      const output = await this.execWhisperWithFallback(this.modelPath, tempPath, whisperComputeType)
      const { stdout, stderr } = output

      const fromFile = this.readTextFallback(tempPath)
      if (fromFile) return s2tConverter(fromFile)

      const fromOutput = this.extractSegmentText(`${stdout}\n${stderr}`)
      if (fromOutput) return s2tConverter(fromOutput)

      throw new Error('語音辨識失敗，Whisper 未回傳可用結果。')
    } finally {
      this.cleanupTempFiles(tempPath)
    }
  }

  /**
   * Transcribe a WAV buffer with segment-level timestamps using the `main`
   * CLI (which supports -oj structured JSON output). The whisper.cpp server
   * bundled with whisper-node only returns plain text, so file transcription
   * needs the CLI path even though it reloads the model per invocation.
   */
  async transcribeFileWithSegments(
    wavBuffer: Buffer,
    modelPath: string,
    whisperComputeType: WhisperComputeType,
    signal?: AbortSignal
  ): Promise<{ text: string; segments: TranscriptSegment[] }> {
    const id = `vtp-file-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    const tempWav = join(app.getPath('temp'), `${id}.wav`)
    const tempOutStem = join(app.getPath('temp'), id)
    const tempJson = `${tempOutStem}.json`

    await writeFile(tempWav, wavBuffer)

    try {
      await this.runMainCliWithFallback(modelPath, tempWav, tempOutStem, whisperComputeType, signal)

      if (!existsSync(tempJson)) {
        throw new Error('Whisper CLI 未產生 JSON 輸出')
      }

      const raw = readFileSync(tempJson, 'utf8')
      const parsed = JSON.parse(raw) as WhisperMainJsonOutput
      const transcription = Array.isArray(parsed.transcription) ? parsed.transcription : []

      const segments: TranscriptSegment[] = []
      for (const entry of transcription) {
        const text = (entry.text ?? '').trim()
        if (!text) continue
        const startMs = typeof entry.offsets?.from === 'number' ? entry.offsets.from : null
        const endMs = typeof entry.offsets?.to === 'number' ? entry.offsets.to : null
        if (startMs === null || endMs === null) continue
        segments.push({
          startMs: Math.max(0, startMs),
          endMs: Math.max(startMs, endMs),
          text: s2tConverter(text)
        })
      }

      const text = segments.map(s => s.text).join('').trim()
      return { text, segments }
    } finally {
      this.cleanupMainCliTempFiles(tempWav, tempOutStem)
    }
  }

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
    // -mc 0: --max-context 0. Store zero text-context tokens, which means
    //        the previous segment's transcribed text is NOT fed as initial
    //        prompt to the next segment. This breaks the dominant
    //        cross-segment decoder-loop propagation mechanism: without it,
    //        one bad segment ("在這裡面上的設計") gets fed to the next
    //        segment as a prompt, biasing it toward the same output,
    //        producing 30+ identical hallucinated segments on noisy/echo
    //        audio. Functional equivalent of --no-context (which is absent
    //        from this vendored whisper.cpp build). Trade-off: lose
    //        LM-style coherence across segment boundaries (anaphora, topic
    //        continuation). Acceptable because output is verbatim
    //        transcription, paragraphs are timestamp-grouped, and
    //        per-paragraph LLM correction recovers most coherence
    //        downstream.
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
      '-mc', '0',
      '-tpi', '0.2',
      '-et', '2.4',
      '-oj',
      '-of', outStem
    ]

    const vadModelPath = this.resolveVadModelPath()
    if (vadModelPath) {
      args.push('--vad', '--vad-model', vadModelPath)
    } else {
      console.warn('VoiceTypeLocal: silero VAD model not found, running without --vad (expect more hallucinations on silent regions)')
    }

    if (whisperComputeType === 'cpu') {
      return ['-ng', ...args]
    }
    return args
  }

  /**
   * Try the modern (vendored) whisper-cli first; if it isn't available
   * (e.g. unsupported platform) or fails, fall back to the legacy `main`
   * binary bundled with whisper-node.
   */
  private async runMainCliWithFallback(
    modelPath: string,
    wavPath: string,
    outStem: string,
    requestedComputeType: WhisperComputeType,
    signal?: AbortSignal
  ): Promise<void> {
    const modernBinary = this.resolveModernWhisperCliBinary()

    if (modernBinary) {
      try {
        await this.runMainCli(
          modernBinary,
          this.buildMainCliArgs(modelPath, wavPath, outStem, requestedComputeType),
          signal
        )
        return
      } catch (error) {
        if (signal?.aborted) throw error
        console.warn('VoiceTypeLocal: modern whisper-cli failed, falling back to legacy:', error)
        // fall through to legacy path
      }
    }

    const primaryBinary = this.resolveWhisperMainBinary(requestedComputeType)

    try {
      await this.runMainCli(
        primaryBinary.path,
        this.buildMainCliArgs(modelPath, wavPath, outStem, primaryBinary.effectiveComputeType),
        signal
      )
    } catch (error) {
      if (requestedComputeType !== 'cuda' || primaryBinary.effectiveComputeType !== 'cuda') {
        throw error
      }

      const fallbackBinary = this.resolveWhisperMainBinary('cpu')
      if (fallbackBinary.path === primaryBinary.path && fallbackBinary.effectiveComputeType === primaryBinary.effectiveComputeType) {
        throw error
      }

      await this.runMainCli(
        fallbackBinary.path,
        this.buildMainCliArgs(modelPath, wavPath, outStem, fallbackBinary.effectiveComputeType),
        signal
      )
    }
  }

  private resolveModernWhisperCliBinary(): string | null {
    const ext = process.platform === 'win32' ? '.exe' : ''
    const dirName =
      process.platform === 'darwin' ? 'whisper-darwin-arm64'
      : process.platform === 'win32' ? 'whisper-win32'
      : 'whisper-linux-x64'
    const ctx = this.getBinaryPathContext()
    const candidates = [
      ...getBinaryPathCandidates(`whisper-bin/whisper-cli${ext}`, ctx),
      ...getBinaryPathCandidates(`vendor/${dirName}/whisper-cli${ext}`, ctx)
    ]
    return candidates.find(p => existsSync(p)) ?? null
  }

  private resolveVadModelPath(): string | null {
    const ctx = this.getBinaryPathContext()
    const candidates = getBinaryPathCandidates('models/vad/ggml-silero-v5.1.2.bin', ctx)
    return candidates.find(p => existsSync(p)) ?? null
  }

  private runMainCli(binaryPath: string, args: string[], signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const child = spawn(binaryPath, args, { stdio: ['ignore', 'pipe', 'pipe'], cwd: app.getPath('home') })
      let stderrTail = ''

      const onAbort = (): void => {
        try { child.kill('SIGKILL') } catch { /* ignore */ }
      }
      if (signal) {
        if (signal.aborted) onAbort()
        else signal.addEventListener('abort', onAbort, { once: true })
      }

      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (chunk: string) => {
        stderrTail = (stderrTail + chunk).slice(-2000)
      })
      child.on('error', error => {
        if (signal) signal.removeEventListener('abort', onAbort)
        reject(error)
      })
      child.on('close', code => {
        if (signal) signal.removeEventListener('abort', onAbort)
        if (signal?.aborted) {
          reject(new Error('cancelled'))
          return
        }
        if (code !== 0) {
          const detail = stderrTail.trim()
          reject(new Error(detail ? `Whisper CLI 失敗：${detail}` : `Whisper CLI 失敗 (exit ${code})`))
          return
        }
        resolve()
      })
    })
  }

  private cleanupMainCliTempFiles(tempWav: string, tempOutStem: string): void {
    const files = [tempWav, `${tempOutStem}.json`, `${tempOutStem}.txt`]
    for (const file of files) {
      try { unlinkSync(file) } catch { /* ignore */ }
    }
  }

  toWhisperWav(samples: Float32Array, inputSampleRateHz = 16000): Buffer {
    const normalizedRate = Number.isFinite(inputSampleRateHz) && inputSampleRateHz > 0
      ? Math.round(inputSampleRateHz)
      : 16000
    const processed = normalizedRate === 16000
      ? samples
      : this.resampleLinear(samples, normalizedRate, 16000)
    return this.float32ToWav(processed, 16000)
  }

  private getBinaryPathContext() {
    return {
      appPath: app.getAppPath(),
      baseDir: __dirname,
      cwd: process.cwd(),
      isPackaged: app.isPackaged,
      resourcesPath: process.resourcesPath
    }
  }

  private resolveWhisperMainBinary(requestedComputeType: WhisperComputeType): ResolvedWhisperBinary {
    return resolveWhisperBinary('main', requestedComputeType, this.getBinaryPathContext())
  }

  private async execWhisperWithFallback(
    modelPath: string,
    wavPath: string,
    requestedComputeType: WhisperComputeType
  ): Promise<{ stdout: string; stderr: string }> {
    const primaryBinary = this.resolveWhisperMainBinary(requestedComputeType)

    try {
      return await this.execWhisper(
        primaryBinary.path,
        this.buildWhisperArgs(modelPath, wavPath, primaryBinary.effectiveComputeType)
      )
    } catch (error) {
      if (requestedComputeType !== 'cuda' || primaryBinary.effectiveComputeType !== 'cuda') {
        throw error
      }

      const fallbackBinary = this.resolveWhisperMainBinary('cpu')
      if (fallbackBinary.path === primaryBinary.path && fallbackBinary.effectiveComputeType === primaryBinary.effectiveComputeType) {
        throw error
      }

      return await this.execWhisper(
        fallbackBinary.path,
        this.buildWhisperArgs(modelPath, wavPath, fallbackBinary.effectiveComputeType)
      )
    }
  }

  private resolveWhisperBinary(): string {
    const ext = process.platform === 'win32' ? '.exe' : ''
    const candidates = getBinaryPathCandidates(`node_modules/whisper-node/lib/whisper.cpp/main${ext}`, {
      appPath: app.getAppPath(),
      baseDir: __dirname,
      cwd: process.cwd(),
      isPackaged: app.isPackaged,
      resourcesPath: process.resourcesPath
    })

    const binary = candidates.find(candidate => existsSync(candidate))
    if (!binary) {
      throw new Error('找不到 whisper.cpp 執行檔，請重新安裝依賴後再試。')
    }

    return binary
  }

  private execWhisper(binaryPath: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
    return new Promise((resolve, reject) => {
      execFile(
        binaryPath,
        args,
        { timeout: 45000, maxBuffer: 8 * 1024 * 1024, cwd: app.getPath('home') },
        (error, stdout, stderr) => {
          if (error) {
            const stderrText = (stderr ?? '').trim()
            const detail = stderrText ? `：${stderrText}` : ''
            reject(new Error(`語音辨識逾時或執行失敗${detail}`))
            return
          }

          resolve({ stdout: stdout ?? '', stderr: stderr ?? '' })
        }
      )
    })
  }

  private extractSegmentText(output: string): string {
    const lines = output
      .split('\n')
      .map(line => line.trim())
      .filter(Boolean)

    const segments = lines
      .map(line => line.match(/^\[[0-9:.]+\s+-->\s+[0-9:.]+\]\s*(.+)$/))
      .filter((match): match is RegExpMatchArray => Boolean(match))
      .map(match => match[1].trim())
      .filter(Boolean)

    return segments.join('').trim()
  }

  private readTextFallback(tempPath: string): string {
    const candidates = [
      `${tempPath}.txt`,
      tempPath.replace(/\.wav$/i, '.txt')
    ]

    for (const candidate of candidates) {
      try {
        if (!existsSync(candidate)) continue
        const content = readFileSync(candidate, 'utf8').trim()
        if (content) {
          return content
        }
      } catch {
        // ignore fallback read errors
      }
    }

    return ''
  }

  private cleanupTempFiles(tempPath: string): void {
    const files = [
      tempPath,
      `${tempPath}.txt`,
      tempPath.replace(/\.wav$/i, '.txt'),
      `${tempPath}.srt`,
      `${tempPath}.vtt`
    ]

    for (const file of files) {
      try {
        unlinkSync(file)
      } catch {
        // ignore cleanup failures
      }
    }
  }

  private resampleLinear(input: Float32Array, fromRate: number, toRate: number): Float32Array {
    if (fromRate === toRate || input.length === 0) return input

    const ratio = fromRate / toRate
    const outputLength = Math.max(1, Math.round(input.length / ratio))
    const output = new Float32Array(outputLength)

    for (let i = 0; i < outputLength; i++) {
      const sourceIndex = i * ratio
      const left = Math.floor(sourceIndex)
      const right = Math.min(left + 1, input.length - 1)
      const t = sourceIndex - left
      output[i] = input[left] * (1 - t) + input[right] * t
    }

    return output
  }

  public float32ToWav(samples: Float32Array, sampleRate: number): Buffer {
    const numChannels = 1
    const bitsPerSample = 16
    const byteRate = sampleRate * numChannels * bitsPerSample / 8
    const blockAlign = numChannels * bitsPerSample / 8
    const dataLength = samples.length * 2
    const buffer = Buffer.alloc(44 + dataLength)

    // WAV header
    buffer.write('RIFF', 0)
    buffer.writeUInt32LE(36 + dataLength, 4)
    buffer.write('WAVE', 8)
    buffer.write('fmt ', 12)
    buffer.writeUInt32LE(16, 16) // chunk size
    buffer.writeUInt16LE(1, 20) // PCM format
    buffer.writeUInt16LE(numChannels, 22)
    buffer.writeUInt32LE(sampleRate, 24)
    buffer.writeUInt32LE(byteRate, 28)
    buffer.writeUInt16LE(blockAlign, 32)
    buffer.writeUInt16LE(bitsPerSample, 34)
    buffer.write('data', 36)
    buffer.writeUInt32LE(dataLength, 40)

    // Convert float32 to int16
    for (let i = 0; i < samples.length; i++) {
      const s = Math.max(-1, Math.min(1, samples[i]))
      buffer.writeInt16LE(Math.round(s * 32767), 44 + i * 2)
    }

    return buffer
  }

  private getManagedModelSize(model: WhisperModelName, customFolder?: string): number | null {
    const filePath = this.getManagedModelPath(model, customFolder)
    if (!existsSync(filePath)) return null
    try {
      return statSync(filePath).size
    } catch {
      return null
    }
  }

  private buildWhisperArgs(
    modelPath: string,
    wavPath: string,
    whisperComputeType: WhisperComputeType
  ): string[] {
    const args = [
      '-m', modelPath,
      '-f', wavPath,
      '-l', 'zh',
      '-otxt'
    ]

    if (whisperComputeType === 'cpu') {
      return ['-ng', ...args]
    }

    return args
  }
}

// Shape of JSON emitted by whisper.cpp `main` CLI with `-oj`.
interface WhisperMainJsonOutput {
  transcription?: Array<{
    offsets?: { from: number; to: number }
    timestamps?: { from: string; to: string }
    text?: string
  }>
}
