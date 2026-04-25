/**
 * Forced alignment for Whisper transcripts using wav2vec2-CTC posteriors.
 *
 * Layout:
 *   - Pure helpers (CTC Viterbi, WAV prep) — unit-testable in isolation.
 *   - Impure helpers (ONNX session loader, top-level forcedAlign) — depend
 *     on onnxruntime-node and fs; covered by E2E tests with a real model.
 */

import * as ort from 'onnxruntime-node'
import { readFileSync } from 'fs'

const NEG_INF = -1e30  // Float32 won't survive -Infinity in arithmetic

/**
 * Build the Viterbi trellis for CTC forced alignment.
 *
 * Single-state-per-character formulation: at each (frame, char) cell we
 * track the best log-probability of a path that has emitted chars 0..s
 * by frame t. Two transitions are allowed:
 *   - stay:    extend along blank or repeat the current char
 *   - advance: emit the current char for the first time (from char s-1)
 *
 * Note: `Math.max(em[blank], em[char])` for the stay transition is correct
 * because we add the per-frame log-probability to the accumulated log-score
 * (log-space Viterbi: max in log-space corresponds to max-product).
 *
 * @param emission  Flat [T*V] log-probability matrix (row-major: emission[t*V + v])
 * @param T         Number of audio frames
 * @param V         Vocabulary size
 * @param tokens    Token IDs of the target text, length N
 * @param blankId   The CTC blank token ID
 * @returns Flat [T*N] trellis (row-major), with -inf for unreachable cells
 */
export function buildCtcTrellis(
  emission: Float32Array,
  T: number,
  V: number,
  tokens: number[],
  blankId: number
): Float32Array {
  const N = tokens.length
  if (N === 0 || T === 0) return new Float32Array(0)

  const trellis = new Float32Array(T * N).fill(NEG_INF)
  // Initial: frame 0 emits first token
  trellis[0 * N + 0] = emission[0 * V + tokens[0]]

  for (let t = 1; t < T; t++) {
    for (let s = 0; s < N; s++) {
      // Transition 1: stay on token s (consume blank or repeat current char)
      const stay = trellis[(t - 1) * N + s] + Math.max(
        emission[t * V + blankId],
        emission[t * V + tokens[s]]
      )
      // Transition 2: advance from token s-1 (emit current char for first time)
      const advance = s > 0
        ? trellis[(t - 1) * N + (s - 1)] + emission[t * V + tokens[s]]
        : NEG_INF
      trellis[t * N + s] = Math.max(stay, advance)
    }
  }
  return trellis
}

/**
 * Backtrack the trellis to recover the optimal alignment path.
 *
 * For each (frame t, char s), reconstructs which transition produced the
 * cell's score (stay vs advance) and walks back from (T-1, N-1) to find
 * the frame at which each char first emerged.
 *
 * @param trellis    Pre-computed CTC trellis from buildCtcTrellis
 * @param emission   Log-prob matrix [T*V] — REQUIRED to recompute transition
 *                   scores during backtracking. Do not remove even though it
 *                   may look unused on a quick read.
 * @param T          Number of audio frames
 * @param V          Vocabulary size
 * @param tokens     Token IDs of the target text, length N
 * @param blankId    The CTC blank token ID
 * @returns For each token (length N), the frame index of its first emission.
 */
export function backtrackCtcTrellis(
  trellis: Float32Array,
  emission: Float32Array,
  T: number,
  V: number,
  tokens: number[],
  blankId: number
): number[] {
  const N = tokens.length
  if (N === 0 || T === 0) return []

  const firstEmission = new Array<number>(N).fill(0)
  let s = N - 1
  // The optimal end is at trellis[T-1, N-1]
  firstEmission[s] = T - 1  // tentative; we'll refine as we walk back

  for (let t = T - 1; t > 0 && s >= 0; t--) {
    if (s === 0) continue  // first token can't advance further
    const prevStay = trellis[(t - 1) * N + s]
    const prevAdvance = trellis[(t - 1) * N + (s - 1)]
    const tookAdvance = prevAdvance + emission[t * V + tokens[s]] >=
                        prevStay + Math.max(emission[t * V + blankId], emission[t * V + tokens[s]])
    if (tookAdvance) {
      firstEmission[s] = t  // s emitted at frame t
      s -= 1
    }
  }
  if (s === 0) firstEmission[0] = 0  // first token always emits at frame 0 in this formulation
  return firstEmission
}

/**
 * Convert a 16-bit PCM mono WAV buffer to float32 samples in [-1, 1].
 * Skips the WAV header by scanning for the "data" chunk and reads only the
 * data section. Robust to extra (e.g. LIST/INFO) chunks before the data.
 */
export function wavBufferToFloat32(wav: Buffer): Float32Array {
  let dataOffset = -1
  let dataSize = 0
  for (let i = 12; i < wav.length - 8; i++) {
    if (wav.toString('ascii', i, i + 4) === 'data') {
      dataSize = wav.readUInt32LE(i + 4)
      dataOffset = i + 8
      break
    }
  }
  if (dataOffset < 0) throw new Error('WAV: no "data" chunk found')

  const sampleCount = dataSize / 2
  const out = new Float32Array(sampleCount)
  for (let i = 0; i < sampleCount; i++) {
    const v = wav.readInt16LE(dataOffset + i * 2)
    out[i] = v < 0 ? v / 32768 : v / 32767
  }
  return out
}

/**
 * One ONNX session + the vocab + a few derived constants. Created once via
 * loadAlignmentSession and reused across many forcedAlign calls (per-chunk).
 */
export interface AlignmentSession {
  ortSession: ort.InferenceSession
  vocab: Map<string, number>      // char → token id
  reverseVocab: string[]          // token id → char
  blankTokenId: number
  unkTokenId: number
  sampleRate: 16000
  hopMs: number                   // ms per CTC output frame; wav2vec2 stride is 320 samples @16k = 20ms
}

/**
 * Load the wav2vec2 ONNX model and its vocab.json into an alignment session.
 * `vocabPath` should point at a HF tokenizer vocab.json (char → id mapping).
 */
export async function loadAlignmentSession(
  modelPath: string,
  vocabPath: string
): Promise<AlignmentSession> {
  const ortSession = await ort.InferenceSession.create(modelPath, {
    executionProviders: ['cpu'],
    graphOptimizationLevel: 'all',
  })

  const rawVocab = JSON.parse(readFileSync(vocabPath, 'utf8')) as Record<string, number>
  const vocab = new Map<string, number>(Object.entries(rawVocab))
  const reverseVocab: string[] = []
  for (const [k, v] of vocab) reverseVocab[v] = k

  // wav2vec2 conventional: '<pad>' is blank; '<unk>' for unknown
  const blankTokenId = vocab.get('<pad>') ?? vocab.get('[PAD]') ?? 0
  const unkTokenId = vocab.get('<unk>') ?? vocab.get('[UNK]') ?? blankTokenId

  return {
    ortSession,
    vocab,
    reverseVocab,
    blankTokenId,
    unkTokenId,
    sampleRate: 16000,
    hopMs: 20,
  }
}
