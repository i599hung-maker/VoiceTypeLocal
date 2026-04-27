import record from 'node-record-lpcm16'
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'child_process'
import { dirname, join } from 'path'
import { existsSync } from 'fs'
import { Readable } from 'stream'
import { app } from 'electron'

type RecorderBackend = string

interface RecordingHandle {
  stream(): Readable
  stop(): void
}

export class AudioRecorder {
  private static resolvedRecorderBackend: RecorderBackend | null = null
  private static resolvedCaptureSampleRateHz: number | null = null
  private recording: RecordingHandle | null = null
  private audioChunks: Buffer[] = []
  private startTime: number = 0
  private captureSampleRateHz: number = 16000
  onAudioLevel: ((level: number) => void) | null = null
  /**
   * Fired for every raw PCM chunk emitted by the recording backend.
   * Used by live-transcription mode; push-to-talk leaves this null.
   * Sample format: signed 16-bit little-endian mono at `sampleRateHz`.
   */
  onPcmChunk: ((chunk: Buffer, sampleRateHz: number) => void) | null = null

  private commandExists(command: string): boolean {
    const resolver = process.platform === 'win32' ? 'where' : 'which'
    const result = spawnSync(resolver, [command], { stdio: 'ignore' })
    return result.status === 0
  }

  private absoluteCommandExists(commandPath: string): boolean {
    const result = spawnSync(commandPath, ['--version'], { stdio: 'ignore' })
    return result.status === 0
  }

  private prependPathEntry(entry: string): void {
    const sep = process.platform === 'win32' ? ';' : ':'
    const pathItems = (process.env.PATH ?? '').split(sep).filter(Boolean)
    if (pathItems.includes(entry)) return
    process.env.PATH = [entry, ...pathItems].join(sep)
  }

  private resolveCommand(command: string): string | null {
    if (this.commandExists(command)) {
      return command
    }

    // On Windows, check for bundled SoX in app resources
    if (process.platform === 'win32' && command === 'sox') {
      const bundledDir = app.isPackaged
        ? join(process.resourcesPath, 'sox')
        : join(__dirname, '..', '..', '..', 'vendor', 'sox-win32')
      const bundledPath = join(bundledDir, 'sox.exe')
      if (existsSync(bundledPath)) {
        this.prependPathEntry(bundledDir)
        if (this.commandExists(command)) {
          return command
        }
      }
    }

    // On macOS, check for bundled SoX in app resources
    if (process.platform === 'darwin' && (command === 'sox' || command === 'rec')) {
      const bundledDir = app.isPackaged
        ? join(process.resourcesPath, 'sox')
        : join(__dirname, '..', '..', '..', 'vendor', 'sox-darwin-arm64')
      const bundledPath = join(bundledDir, command)
      if (existsSync(bundledPath)) {
        this.prependPathEntry(bundledDir)
        if (this.commandExists(command)) {
          return command
        }
      }
    }

    if (process.platform === 'darwin') {
      const macCandidates = [
        `/opt/homebrew/bin/${command}`,
        `/usr/local/bin/${command}`
      ]
      for (const candidate of macCandidates) {
        if (this.absoluteCommandExists(candidate)) {
          this.prependPathEntry(dirname(candidate))
          if (this.commandExists(command)) {
            return command
          }
        }
      }
    }

    return null
  }

  private resolveRecorderBackend(): RecorderBackend {
    const candidates: RecorderBackend[] =
      process.platform === 'win32'
        ? ['sox']
        : ['sox', 'rec', 'arecord']

    for (const candidate of candidates) {
      const resolved = this.resolveCommand(candidate)
      if (resolved) {
        return resolved
      }
    }

    if (process.platform === 'darwin') {
      throw new Error('找不到錄音後端（sox/rec）。請先安裝 SoX：brew install sox')
    }

    if (process.platform === 'win32') {
      throw new Error('找不到錄音後端（sox）。請安裝 SoX 並確認已加入 PATH')
    }

    throw new Error('找不到錄音後端（sox/rec/arecord）。請先安裝 SoX')
  }

  private resolveCaptureSampleRate(recorderBackend: string): number {
    // On macOS, CoreAudio devices are commonly 48kHz and forcing 16kHz is often ignored.
    if (process.platform === 'darwin' && (recorderBackend === 'sox' || recorderBackend === 'rec')) {
      return 48000
    }
    return 16000
  }

  private startWindowsSox(sampleRateHz: number): RecordingHandle {
    const args = [
      '-t', 'waveaudio', '-d',
      '--no-show-progress',
      '-c', '1',
      '-r', String(sampleRateHz),
      '-b', '16',
      '-e', 'signed-integer',
      '-t', 'raw',
      '-'
    ]
    const cp: ChildProcessWithoutNullStreams = spawn('sox', args, { stdio: 'pipe' })
    const out = cp.stdout
    cp.on('close', code => {
      if (code !== 0 && code !== null) {
        out.emit('error', new Error(`sox exited with code ${code}`))
      }
    })
    cp.on('error', err => out.emit('error', err))
    return {
      stream: () => out,
      stop: () => { try { cp.kill() } catch { /* ignore */ } }
    }
  }

  startRecording(): Promise<void> {
    this.audioChunks = []
    this.startTime = 0
    if (!AudioRecorder.resolvedRecorderBackend) {
      const recorderBackend = this.resolveRecorderBackend()
      AudioRecorder.resolvedRecorderBackend = recorderBackend
      AudioRecorder.resolvedCaptureSampleRateHz = this.resolveCaptureSampleRate(recorderBackend)
    }

    const recorderBackend = AudioRecorder.resolvedRecorderBackend
    if (!recorderBackend) {
      throw new Error('無法解析錄音後端')
    }
    this.captureSampleRateHz = AudioRecorder.resolvedCaptureSampleRateHz ?? 16000

    try {
      if (process.platform === 'win32' && recorderBackend === 'sox') {
        this.recording = this.startWindowsSox(this.captureSampleRateHz)
      } else {
        this.recording = record.record({
          sampleRate: this.captureSampleRateHz,
          channels: 1,
          audioType: 'raw',
          recorder: recorderBackend
        }) as unknown as RecordingHandle
      }
    } catch (error) {
      throw new Error(`無法啟動錄音：${String(error)}`)
    }

    const stream = this.recording.stream()
    let firstData = false

    return new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        if (!firstData) {
          reject(new Error('錄音啟動逾時，未收到音訊資料。請檢查麥克風設定。'))
        }
      }, 5000)

      stream.on('data', (chunk: Buffer) => {
        if (!firstData) {
          firstData = true
          this.startTime = Date.now()
          clearTimeout(timeout)
          resolve()
        }

        this.audioChunks.push(chunk)

        if (this.onPcmChunk) {
          this.onPcmChunk(chunk, this.captureSampleRateHz)
        }

        // Compute RMS audio level for visualizer
        if (this.onAudioLevel && chunk.byteLength >= 2) {
          const int16 = new Int16Array(chunk.buffer, chunk.byteOffset, chunk.byteLength / 2)
          let sum = 0
          for (let i = 0; i < int16.length; i++) {
            const s = int16[i] / 32768.0
            sum += s * s
          }
          const rms = Math.sqrt(sum / int16.length)
          const level = Math.min(1, rms / 0.12)
          this.onAudioLevel(level)
        }
      })

      stream.on('error', (err: Error) => {
        clearTimeout(timeout)
        if (!firstData) reject(err)
      })
    })
  }

  async stopRecording(): Promise<{ samples: Float32Array; durationSeconds: number; sampleRateHz: number }> {
    // Wait for SoX to flush remaining audio buffers before collecting samples
    if (this.recording) {
      const stream = this.recording.stream()
      await new Promise<void>(resolve => {
        const timeout = setTimeout(resolve, 1000)
        stream.once('end', () => { clearTimeout(timeout); resolve() })
        stream.once('close', () => { clearTimeout(timeout); resolve() })
        this.recording!.stop()
      })
      this.recording = null
    }

    // Concatenate all chunks into a single Float32Array (mono)
    const totalLength = this.audioChunks.reduce((acc, buf) => acc + buf.byteLength / 2, 0)
    if (totalLength === 0) {
      this.audioChunks = []
      throw new Error('未錄到音訊。請確認麥克風權限與輸入裝置後再試。')
    }

    const samples = new Float32Array(totalLength)
    let offset = 0
    for (const chunk of this.audioChunks) {
      const int16 = new Int16Array(chunk.buffer, chunk.byteOffset, chunk.byteLength / 2)
      for (let i = 0; i < int16.length; i++) {
        samples[offset++] = int16[i] / 32768.0
      }
    }

    // Calculate duration from actual sample count instead of wall-clock time
    const durationSeconds = totalLength / this.captureSampleRateHz

    this.audioChunks = []
    return { samples, durationSeconds, sampleRateHz: this.captureSampleRateHz }
  }
}
