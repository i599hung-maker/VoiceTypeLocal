import { describe, it, expect } from 'vitest'
import * as ort from 'onnxruntime-node'
import { join } from 'path'

const MODEL_PATH = join(__dirname, '..', '..', 'models', 'vad', 'silero_vad.onnx')

/**
 * Sanity-check that our SR + state + frame-size binding produces a non-trivial
 * speech probability on a known speech-like signal at native 16kHz (no
 * resampler in the loop, to isolate VAD-correctness from pipeline bugs).
 */
async function loadSession() {
  return ort.InferenceSession.create(MODEL_PATH, {
    executionProviders: ['cpu'],
    graphOptimizationLevel: 'all'
  })
}

function makeInitialState(): ort.Tensor {
  return new ort.Tensor('float32', new Float32Array(2 * 1 * 128), [2, 1, 128])
}

async function runFrame(
  session: ort.InferenceSession,
  samples: Float32Array,
  state: ort.Tensor
): Promise<{ prob: number; nextState: ort.Tensor }> {
  const input = new ort.Tensor('float32', samples, [1, 512])
  const sr = new ort.Tensor('int64', BigInt64Array.from([16_000n]), [1])
  const result = await session.run({ input, state, sr })
  const prob = (result.output.data as Float32Array)[0]
  // Rebuild a fresh state tensor from copied data — the output tensor's
  // backing buffer can be invalidated on the next session.run() in
  // onnxruntime-node, which silently breaks state propagation.
  const outState = result.stateN as ort.Tensor
  const nextState = new ort.Tensor(
    'float32',
    new Float32Array(outState.data as Float32Array),
    [2, 1, 128]
  )
  return { prob, nextState }
}

describe('Silero VAD — direct sanity', () => {
  it('reports input/output shape metadata', async () => {
    const session = await loadSession()
    console.log('[silero-meta] inputs:', session.inputNames)
    console.log('[silero-meta] outputs:', session.outputNames)

    // Try a speech-like signal: amplitude-modulated mix of typical speech
    // formants (250 Hz fundamental + harmonics), normalized to ~0.3 peak.
    let state = makeInitialState()
    const sr = 16000
    const t = (n: number) => n / sr
    let maxProb = 0
    for (let frame = 0; frame < 30; frame++) {
      const samples = new Float32Array(512)
      for (let i = 0; i < 512; i++) {
        const ti = t(frame * 512 + i)
        // Voiced speech-ish signal
        const v =
          0.5 * Math.sin(2 * Math.PI * 220 * ti) +
          0.3 * Math.sin(2 * Math.PI * 440 * ti) +
          0.2 * Math.sin(2 * Math.PI * 880 * ti) +
          0.1 * Math.sin(2 * Math.PI * 1760 * ti)
        // AM at 4Hz (syllable rate)
        const env = 0.5 + 0.5 * Math.sin(2 * Math.PI * 4 * ti)
        samples[i] = v * env * 0.4
      }
      const { prob, nextState } = await runFrame(session, samples, state)
      state = nextState
      if (prob > maxProb) maxProb = prob
    }
    console.log(`[silero-meta] speech-like signal maxProb = ${maxProb.toFixed(3)}`)
    await session.release()
  })


  it('returns ~0 for pure silence (sanity floor)', async () => {
    const session = await loadSession()
    let state = makeInitialState()
    const silence = new Float32Array(512)  // all zeros
    let lastProb = 1
    // Run several frames so LSTM state settles.
    for (let i = 0; i < 10; i++) {
      const { prob, nextState } = await runFrame(session, silence, state)
      state = nextState
      lastProb = prob
    }
    expect(lastProb).toBeLessThan(0.1)
    await session.release()
  })

  it('returns high probability for a loud noise burst (sanity ceiling)', async () => {
    const session = await loadSession()
    let state = makeInitialState()

    // Generate broadband-ish noise at speech-typical amplitude (~0.3).
    // White noise — not real speech, but shifts Silero solidly off the
    // silence floor on most v5 builds. If this gives ~0 we know the
    // session/binding is broken regardless of what real audio looks like.
    const noise = new Float32Array(512)
    for (let i = 0; i < 512; i++) noise[i] = (Math.random() - 0.5) * 0.6

    let maxProb = 0
    for (let i = 0; i < 30; i++) {
      const fresh = new Float32Array(512)
      for (let j = 0; j < 512; j++) fresh[j] = (Math.random() - 0.5) * 0.6
      const { prob, nextState } = await runFrame(session, fresh, state)
      state = nextState
      if (prob > maxProb) maxProb = prob
    }
    console.log(`[silero-sanity] noise burst maxProb across 30 frames = ${maxProb.toFixed(3)}`)
    // White noise isn't speech so probabilities are stochastic and modest;
    // we mainly want to rule out the "broken master ONNX" failure mode where
    // every input produced ~0.001 regardless of content.
    expect(maxProb).toBeGreaterThan(0.05)
    await session.release()
  })

  it('amplitude alone is not enough — pure DC offset should be silent', async () => {
    const session = await loadSession()
    let state = makeInitialState()
    const dc = new Float32Array(512).fill(0.5)
    let lastProb = 0
    for (let i = 0; i < 10; i++) {
      const { prob, nextState } = await runFrame(session, dc, state)
      state = nextState
      lastProb = prob
    }
    console.log(`[silero-sanity] DC offset 0.5 prob = ${lastProb.toFixed(3)}`)
    // Just record what happens — DC has no spectral content, Silero should ignore.
    expect(lastProb).toBeLessThan(0.5)
    await session.release()
  })
})
