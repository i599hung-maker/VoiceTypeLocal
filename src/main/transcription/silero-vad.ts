import * as ort from 'onnxruntime-node'
import { existsSync } from 'fs'
import { app } from 'electron'
import { getBinaryPathCandidates } from '../runtime-paths'

/**
 * Silero VAD v5 (silero_vad.onnx) wrapper.
 *
 * Inputs:
 *   - input: Float32 [1, frame_size]   (frame_size = 512 for 16kHz)
 *   - state: Float32 [2, 1, 128]       (combined LSTM h+c, persists across calls)
 *   - sr:    int64   [1]               (16000)
 * Outputs:
 *   - output: Float32 [1, 1]           (speech probability 0..1)
 *   - stateN: Float32 [2, 1, 128]
 *
 * Stateful: callers MUST send frames in order from the same conversation
 * and must call resetState() at session boundaries. The LSTM hidden state
 * is what gives Silero its sub-frame temporal context.
 */
export class SileroVAD {
  static readonly FRAME_SIZE = 512
  static readonly SAMPLE_RATE = 16_000
  /** Per-frame duration in ms — 512 / 16000 = 32. */
  static readonly FRAME_MS = 32

  private session: ort.InferenceSession | null = null
  /**
   * Backing store for the LSTM state. We stash raw Float32 data and rebuild
   * a fresh ort.Tensor per inference call — onnxruntime-node's output
   * Tensors point into session-owned memory that gets invalidated on the
   * next session.run(), so feeding the previous output Tensor straight back
   * in as input silently corrupts the state and produces all-near-zero
   * probabilities (observed bug, not theoretical).
   */
  private stateData: Float32Array | null = null
  private static readonly STATE_SHAPE: readonly number[] = [2, 1, 128]

  async load(modelPath: string): Promise<void> {
    if (!existsSync(modelPath)) {
      throw new Error(`Silero VAD 模型不存在: ${modelPath}`)
    }
    this.session = await ort.InferenceSession.create(modelPath, {
      executionProviders: ['cpu'],
      graphOptimizationLevel: 'all',
      // Match forced-aligner pattern: disable ONNX's memory arena/pattern
      // caching for stable native memory in long-running streaming sessions.
      enableCpuMemArena: false,
      enableMemPattern: false
    })
    this.resetState()
  }

  resetState(): void {
    this.stateData = new Float32Array(2 * 1 * 128)
  }

  /**
   * Run VAD on exactly FRAME_SIZE samples (32ms of 16kHz mono float32).
   * Returns the speech probability in [0, 1].
   */
  async process(samples: Float32Array): Promise<number> {
    if (!this.session || !this.stateData) {
      throw new Error('SileroVAD 尚未載入')
    }
    if (samples.length !== SileroVAD.FRAME_SIZE) {
      throw new Error(
        `SileroVAD 每次只接受 ${SileroVAD.FRAME_SIZE} 個樣本,收到 ${samples.length}`
      )
    }

    // Build fresh tensors per call. The state input must be a NEW tensor
    // built from copied data — see stateData docstring for why.
    const inputTensor = new ort.Tensor('float32', samples, [1, SileroVAD.FRAME_SIZE])
    const stateTensor = new ort.Tensor('float32', this.stateData, [...SileroVAD.STATE_SHAPE])
    const srTensor = new ort.Tensor('int64', BigInt64Array.from([BigInt(SileroVAD.SAMPLE_RATE)]), [1])
    const result = await this.session.run({
      input: inputTensor,
      state: stateTensor,
      sr: srTensor
    })
    // Snapshot the output state buffer immediately (it may be invalidated by
    // the next session.run()).
    const outState = result.stateN as ort.Tensor
    this.stateData = new Float32Array(outState.data as Float32Array)
    const outData = (result.output as ort.Tensor).data as Float32Array
    return outData[0]
  }

  async dispose(): Promise<void> {
    if (this.session) {
      try { await this.session.release() } catch { /* ignore */ }
    }
    this.session = null
    this.stateData = null
  }
}

/**
 * Resolve the bundled silero_vad.onnx — same lookup pattern as the whisper
 * CLI/server binaries. The file ships in models/vad/ via electron-builder
 * extraResources.
 */
export function resolveSileroVadModelPath(): string {
  const candidates = getBinaryPathCandidates('models/vad/silero_vad.onnx', {
    appPath: app.getAppPath(),
    baseDir: __dirname,
    cwd: process.cwd(),
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath
  })
  const found = candidates.find(c => existsSync(c))
  if (!found) {
    throw new Error(
      'Silero VAD 模型檔遺失(models/vad/silero_vad.onnx)。請重新打包或開發環境下從 GitHub 下載。'
    )
  }
  return found
}
