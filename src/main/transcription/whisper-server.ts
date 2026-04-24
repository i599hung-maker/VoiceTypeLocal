import { app } from 'electron'
import { spawn, type ChildProcessByStdio } from 'child_process'
import { existsSync } from 'fs'
import { createServer } from 'net'
import type { Readable } from 'stream'
import * as OpenCC from 'opencc-js'
import type { AppSettingsData, WhisperComputeType } from '../../shared/types'
import { getBinaryPathCandidates } from '../runtime-paths'
import { resolveWhisperBinary, type ResolvedWhisperBinary } from './whisper-runtime'

const s2tConverter = OpenCC.Converter({ from: 'cn', to: 'tw' })

const WHISPER_SERVER_START_TIMEOUT_MS = 20_000
const WHISPER_SERVER_INFERENCE_TIMEOUT_MS = 120_000
const WHISPER_SERVER_HOST = '127.0.0.1'

type WhisperServerSettingKey =
  | 'useWhisperServer'
  | 'whisperModel'
  | 'whisperComputeType'
  | 'customModelFolder'
  | 'whisperServerAutoStandby'
  | 'whisperServerIdleTimeoutMinutes'

export class WhisperServerManager {
  private process: ChildProcessByStdio<null, Readable, Readable> | null = null
  private port: number | null = null
  private activeModelPath: string | null = null
  private activeBinaryPath: string | null = null
  private activeComputeType: WhisperComputeType | null = null
  private startingPromise: Promise<void> | null = null
  private idleTimer: NodeJS.Timeout | null = null
  private idleTimeoutMs = 30 * 60 * 1000
  private autoStandbyEnabled = true
  private lastStderrSnippet = ''

  async transcribe(
    wavBuffer: Buffer,
    modelPath: string,
    settings: AppSettingsData
  ): Promise<string> {
    this.applyIdleSettings(settings)
    await this.ensureServerReady(modelPath, settings.whisperComputeType)
    this.markActivity()

    try {
      const formData = new FormData()
      const blob = new Blob([wavBuffer], { type: 'audio/wav' })
      formData.append('file', blob, 'recording.wav')
      formData.append('response-format', 'json')

      const response = await fetch(this.getInferenceUrl(), {
        method: 'POST',
        body: formData,
        signal: AbortSignal.timeout(WHISPER_SERVER_INFERENCE_TIMEOUT_MS)
      })

      if (!response.ok) {
        const body = (await response.text()).slice(0, 800).trim()
        const detail = body ? `：${body}` : ''
        throw new Error(`Whisper Server 回應錯誤 (${response.status})${detail}`)
      }

      const json = await response.json() as { text?: string; error?: string }
      if (json.error) {
        throw new Error(`Whisper Server 錯誤：${json.error}`)
      }

      const output = (json.text ?? '')
        .split('\n')
        .map(line => line.trim())
        .filter(Boolean)
        .join('')
        .trim()

      return output ? s2tConverter(output) : ''
    } finally {
      this.markActivity()
    }
  }

  onSettingsChanged(settings: AppSettingsData, changedKey: WhisperServerSettingKey): void {
    this.applyIdleSettings(settings)

    if (!settings.useWhisperServer) {
      void this.stopServer('setting-disabled').catch(error => {
        console.error('VoiceTypePro: failed to stop Whisper Server:', error)
      })
      return
    }

    if (
      changedKey === 'whisperModel' ||
      changedKey === 'whisperComputeType' ||
      changedKey === 'customModelFolder'
    ) {
      void this.stopServer('model-changed').catch(error => {
        console.error('VoiceTypePro: failed to restart Whisper Server:', error)
      })
      return
    }

    this.markActivity()
  }

  async dispose(): Promise<void> {
    await this.stopServer('dispose')
  }

  getRuntimeStatus(): {
    active: boolean
    effectiveComputeType: WhisperComputeType | null
    binaryPath: string | null
  } {
    return {
      active: this.process !== null,
      effectiveComputeType: this.activeComputeType,
      binaryPath: this.activeBinaryPath
    }
  }

  private applyIdleSettings(settings: AppSettingsData): void {
    this.autoStandbyEnabled = settings.whisperServerAutoStandby
    this.idleTimeoutMs = settings.whisperServerIdleTimeoutMinutes * 60 * 1000
  }

  private markActivity(): void {
    if (!this.process) return

    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }

    if (!this.autoStandbyEnabled) return

    this.idleTimer = setTimeout(() => {
      void this.stopServer('idle-timeout').catch(error => {
        console.error('VoiceTypePro: failed to stop idle Whisper Server:', error)
      })
    }, this.idleTimeoutMs)
  }

  private async ensureServerReady(
    modelPath: string,
    whisperComputeType: WhisperComputeType
  ): Promise<void> {
    const resolvedBinary = this.resolveWhisperServerBinaryForCompute(whisperComputeType)

    if (
      this.process &&
      this.port &&
      this.activeModelPath === modelPath &&
      this.activeBinaryPath === resolvedBinary.path &&
      this.activeComputeType === resolvedBinary.effectiveComputeType
    ) return

    if (this.startingPromise) {
      await this.startingPromise
      if (
        this.process &&
        this.port &&
        this.activeModelPath === modelPath &&
        this.activeBinaryPath === resolvedBinary.path &&
        this.activeComputeType === resolvedBinary.effectiveComputeType
      ) return
    }

    this.startingPromise = this.startServer(modelPath, resolvedBinary)
    try {
      await this.startingPromise
    } finally {
      this.startingPromise = null
    }
  }

  private async startServer(modelPath: string, resolvedBinary: ResolvedWhisperBinary): Promise<void> {
    await this.stopServer('restart')

    const binaryPath = resolvedBinary.path
    const port = await this.findAvailablePort()
    // -nt: the bundled whisper.cpp server build returns only plain text via
    // the /inference JSON response regardless of response-format, so there's
    // nothing to gain from leaving segment timestamps on. File transcription
    // uses the CLI (`main` binary) path for proper segment-level timestamps.
    const args = [
      '-m', modelPath,
      '-l', 'zh',
      '-nt',
      '--host', WHISPER_SERVER_HOST,
      '--port', String(port)
    ]
    // Note: GPU offload is controlled at whisper.dll build time (GGML_CUDA).
    // The server binary does not accept -ngl as a CLI flag; passing it
    // causes an "unknown argument" exit. Whether CUDA is used depends on
    // which whisper.dll is bundled.
    void resolvedBinary

    const serverProcess = spawn(binaryPath, args, { stdio: ['ignore', 'pipe', 'pipe'], cwd: app.getPath('home') })
    this.lastStderrSnippet = ''

    serverProcess.stderr.on('data', chunk => {
      const appended = `${this.lastStderrSnippet}${String(chunk)}`
      this.lastStderrSnippet = appended.slice(-1200)
    })

    serverProcess.on('exit', () => {
      if (this.process === serverProcess) {
        this.process = null
        this.port = null
        this.activeModelPath = null
        this.activeBinaryPath = null
        this.activeComputeType = null
        if (this.idleTimer) {
          clearTimeout(this.idleTimer)
          this.idleTimer = null
        }
      }
    })

    this.process = serverProcess
    this.port = port
    this.activeModelPath = modelPath
    this.activeBinaryPath = resolvedBinary.path
    this.activeComputeType = resolvedBinary.effectiveComputeType

    try {
      await this.waitUntilReady(port)
    } catch (error) {
      await this.stopServer('startup-failed')
      if (resolvedBinary.effectiveComputeType === 'cuda') {
        const fallbackBinary = this.resolveWhisperServerBinaryForCompute('cpu')
        if (fallbackBinary.path !== resolvedBinary.path || fallbackBinary.effectiveComputeType !== resolvedBinary.effectiveComputeType) {
          await this.startServer(modelPath, fallbackBinary)
          return
        }
      }
      const stderr = this.lastStderrSnippet.trim()
      const detail = stderr ? `\n${stderr}` : ''
      throw new Error(`Whisper Server 啟動失敗：${String(error)}${detail}`)
    }
  }

  private async stopServer(_reason: string): Promise<void> {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }

    const serverProcess = this.process
    this.process = null
    this.port = null
    this.activeModelPath = null
    this.activeBinaryPath = null
    this.activeComputeType = null

    if (!serverProcess || serverProcess.killed) return

    await new Promise<void>(resolve => {
      const forceKillTimer = setTimeout(() => {
        if (!serverProcess.killed) {
          serverProcess.kill('SIGKILL')
        }
        resolve()
      }, 3000)

      serverProcess.once('exit', () => {
        clearTimeout(forceKillTimer)
        resolve()
      })

      try {
        serverProcess.kill('SIGTERM')
      } catch {
        clearTimeout(forceKillTimer)
        resolve()
      }
    })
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

  private resolveWhisperServerBinaryForCompute(requestedComputeType: WhisperComputeType): ResolvedWhisperBinary {
    return resolveWhisperBinary('server', requestedComputeType, this.getBinaryPathContext())
  }

  private resolveWhisperServerBinary(): string {
    const ext = process.platform === 'win32' ? '.exe' : ''
    const candidates = getBinaryPathCandidates(`node_modules/whisper-node/lib/whisper.cpp/server${ext}`, {
      appPath: app.getAppPath(),
      baseDir: __dirname,
      cwd: process.cwd(),
      isPackaged: app.isPackaged,
      resourcesPath: process.resourcesPath
    })

    const binary = candidates.find(candidate => existsSync(candidate))
    if (!binary) {
      throw new Error('找不到 whisper.cpp server 執行檔，請重新安裝依賴後再試。')
    }

    return binary
  }

  private getInferenceUrl(): string {
    if (!this.port) {
      throw new Error('Whisper Server 尚未就緒。')
    }
    return `http://${WHISPER_SERVER_HOST}:${this.port}/inference`
  }

  private async waitUntilReady(port: number): Promise<void> {
    const startedAt = Date.now()
    let lastError = ''

    while (Date.now() - startedAt < WHISPER_SERVER_START_TIMEOUT_MS) {
      if (!this.process) {
        throw new Error('process exited before ready')
      }

      try {
        const res = await fetch(`http://${WHISPER_SERVER_HOST}:${port}/`, {
          signal: AbortSignal.timeout(1200)
        })
        if (res.ok) return
        lastError = `HTTP ${res.status}`
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error)
      }

      await this.sleep(200)
    }

    throw new Error(lastError || 'timeout')
  }

  private async findAvailablePort(): Promise<number> {
    return await new Promise<number>((resolve, reject) => {
      const server = createServer()
      server.unref()
      server.on('error', reject)
      server.listen(0, WHISPER_SERVER_HOST, () => {
        const address = server.address()
        if (!address || typeof address === 'string') {
          server.close(() => reject(new Error('無法取得可用連接埠')))
          return
        }
        const { port } = address
        server.close(error => {
          if (error) reject(error)
          else resolve(port)
        })
      })
    })
  }

  private async sleep(ms: number): Promise<void> {
    await new Promise(resolve => setTimeout(resolve, ms))
  }
}
