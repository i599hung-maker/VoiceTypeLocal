import { app } from 'electron'
import { join } from 'path'
import { existsSync, mkdirSync, readdirSync } from 'fs'
import { writeFile } from 'fs/promises'
import { readFileSync, unlinkSync } from 'fs'
import { execFile } from 'child_process'
import * as OpenCC from 'opencc-js'
import type { WhisperModelName } from '../../shared/types'

const s2tConverter = OpenCC.Converter({ from: 'cn', to: 'tw' })

const MODEL_FILE_BY_NAME: Record<WhisperModelName, string> = {
  base: 'ggml-base.bin',
  small: 'ggml-small.bin',
  medium: 'ggml-medium.bin',
  'large-v3-turbo': 'ggml-large-v3-turbo.bin'
}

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

  private findModelInFolder(folderPath: string, preferredModel: WhisperModelName): string | null {
    const preferredFilename = MODEL_FILE_BY_NAME[preferredModel]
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

  isModelDownloaded(customFolder?: string, preferredModel: WhisperModelName = 'small'): boolean {
    return this.getModelPath(customFolder, preferredModel) !== null
  }

  async loadModel(customFolder?: string, preferredModel: WhisperModelName = 'small'): Promise<void> {
    this.modelPath = this.getModelPath(customFolder, preferredModel)
    if (!this.modelPath) {
      const defaultDir = this.getDefaultModelDir()
      throw new Error(
        `找不到 ${preferredModel} 模型。請放入 ${MODEL_FILE_BY_NAME[preferredModel]} 到：${defaultDir}`
      )
    }
  }

  async transcribe(samples: Float32Array, inputSampleRateHz = 16000): Promise<string> {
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
    const binaryPath = this.resolveWhisperBinary()

    try {
      const { stdout, stderr } = await this.execWhisper(binaryPath, [
        '-m', this.modelPath,
        '-f', tempPath,
        '-l', 'zh',
        '-otxt'
      ])

      const fromFile = this.readTextFallback(tempPath)
      if (fromFile) return s2tConverter(fromFile)

      const fromOutput = this.extractSegmentText(`${stdout}\n${stderr}`)
      if (fromOutput) return s2tConverter(fromOutput)

      throw new Error('語音辨識失敗，Whisper 未回傳可用結果。')
    } finally {
      this.cleanupTempFiles(tempPath)
    }
  }

  private resolveWhisperBinary(): string {
    const candidates = [
      join(process.cwd(), 'node_modules/whisper-node/lib/whisper.cpp/main'),
      join(app.getAppPath(), 'node_modules/whisper-node/lib/whisper.cpp/main'),
      join(__dirname, '../../node_modules/whisper-node/lib/whisper.cpp/main')
    ]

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
        { timeout: 45000, maxBuffer: 8 * 1024 * 1024 },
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
}
