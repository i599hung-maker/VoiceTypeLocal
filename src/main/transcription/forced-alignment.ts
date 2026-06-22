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
import type { TranscriptSegment } from '../../shared/types'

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
    // Disable ONNX's internal memory pool / pattern caching. Without these,
    // long-running processes accumulate native memory across many
    // forcedAlign calls until BFCArena traps. We pay a small per-call
    // alloc cost in exchange for stable memory across thousands of calls.
    enableCpuMemArena: false,
    enableMemPattern: false,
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

/**
 * Per-character alignment result from forcedAlign.
 */
export interface CharTimestamp {
  char: string
  startMs: number
  endMs: number
}

/**
 * Run wav2vec2 inference + CTC Viterbi alignment on float32 audio samples.
 *
 * Pipeline: float32 samples → ONNX → log-softmax → tokenize text →
 *           Viterbi trellis → backtrack → frame indices → ms timestamps.
 *
 * Caller is responsible for keeping `samples.length / sampleRate` short
 * enough that wav2vec2's O(T²) attention fits in memory — typical limit
 * is ~30 seconds (~480k samples @ 16kHz). Beyond that, ONNX runtime will
 * OOM. For longer audio, slice into windows and call this per window.
 *
 * Returns one entry per character in `text` (in input order). Throws if
 * alignment fails (text longer than available audio frames, ONNX errors).
 */
export async function forcedAlignSamples(
  samples: Float32Array,
  text: string,
  session: AlignmentSession
): Promise<CharTimestamp[]> {
  if (text.length === 0) return []

  // 1. ONNX inference. wav2vec2 ONNX exports take input shape [1, T_audio]
  //    and output logits shape [1, T_frames, V_vocab].
  const inputTensor = new ort.Tensor('float32', samples, [1, samples.length])
  const inputName = session.ortSession.inputNames[0]
  const result = await session.ortSession.run({ [inputName]: inputTensor })
  const outputName = session.ortSession.outputNames[0]
  const logits = result[outputName] as ort.Tensor
  const [, T, V] = logits.dims as [number, number, number]
  const logitsData = logits.data as Float32Array

  // 2. Log-softmax along vocab axis (numerically stable: subtract max first)
  const emission = new Float32Array(T * V)
  for (let t = 0; t < T; t++) {
    let maxLogit = -Infinity
    for (let v = 0; v < V; v++) {
      const x = logitsData[t * V + v]
      if (x > maxLogit) maxLogit = x
    }
    let sumExp = 0
    for (let v = 0; v < V; v++) sumExp += Math.exp(logitsData[t * V + v] - maxLogit)
    const logZ = maxLogit + Math.log(sumExp)
    for (let v = 0; v < V; v++) emission[t * V + v] = logitsData[t * V + v] - logZ
  }

  // 3. Tokenize text. Unknown chars → unk token (still consumes a frame
  //    with whatever probability the model assigns to <unk>).
  const chars = Array.from(text)  // handles surrogate pairs / CJK correctly
  const tokens = chars.map(c => session.vocab.get(c) ?? session.unkTokenId)

  // 4. Sanity check: text length cannot exceed available frames
  if (chars.length > T) {
    throw new Error(`alignment: text (${chars.length} chars) longer than audio frames (${T})`)
  }

  // 5. Viterbi forced alignment
  const trellis = buildCtcTrellis(emission, T, V, tokens, session.blankTokenId)
  const firstFrames = backtrackCtcTrellis(trellis, emission, T, V, tokens, session.blankTokenId)

  // 6. Convert frames → ms; each char's endMs is next char's startMs (or end of audio)
  const out: CharTimestamp[] = []
  for (let i = 0; i < chars.length; i++) {
    const startMs = Math.round(firstFrames[i] * session.hopMs)
    const endMs = i + 1 < chars.length
      ? Math.round(firstFrames[i + 1] * session.hopMs)
      : Math.round(T * session.hopMs)
    out.push({ char: chars[i], startMs, endMs: Math.max(startMs, endMs) })
  }
  return out
}

/**
 * Convenience wrapper: WAV buffer → float32 → forcedAlignSamples.
 * For long audio, prefer slicing into windows of float32 samples and
 * calling forcedAlignSamples directly to avoid repeated WAV parsing.
 */
export async function forcedAlign(
  wavBuffer: Buffer,
  text: string,
  session: AlignmentSession
): Promise<CharTimestamp[]> {
  if (text.length === 0) return []
  const samples = wavBufferToFloat32(wavBuffer)
  return forcedAlignSamples(samples, text, session)
}

export type AlignmentWindow =
  | { kind: 'align'; startMs: number; endMs: number; segments: TranscriptSegment[] }
  | { kind: 'skip'; segments: TranscriptSegment[] }

/**
 * Group whisper segments into windows of at most `maxWindowMs` audio span.
 * Greedy: a window ends when adding the next segment would exceed the limit.
 *
 * Single segments longer than `maxWindowMs` are emitted alone as `kind:'skip'`
 * windows — they keep Whisper's original timestamps and never reach wav2vec2,
 * which would OOM on tensors that long (attention is O(T²)).
 */
export function groupSegmentsForAlignment(
  segments: TranscriptSegment[],
  maxWindowMs: number
): AlignmentWindow[] {
  const windows: AlignmentWindow[] = []
  if (segments.length === 0) return windows

  let currentStart = segments[0].startMs
  let currentSegs: TranscriptSegment[] = []

  const flushAlign = () => {
    if (currentSegs.length === 0) return
    windows.push({
      kind: 'align',
      startMs: currentStart,
      endMs: currentSegs[currentSegs.length - 1].endMs,
      segments: currentSegs,
    })
    currentSegs = []
  }

  for (const seg of segments) {
    const segSpan = seg.endMs - seg.startMs
    if (segSpan > maxWindowMs) {
      // Oversized single segment → flush any in-progress align, then emit skip alone.
      flushAlign()
      windows.push({ kind: 'skip', segments: [seg] })
      currentStart = seg.endMs   // any future segment starts a fresh align window
      continue
    }
    if (currentSegs.length > 0 && (seg.endMs - currentStart) > maxWindowMs) {
      flushAlign()
      currentStart = seg.startMs
    }
    if (currentSegs.length === 0) currentStart = seg.startMs
    currentSegs.push(seg)
  }
  flushAlign()
  return windows
}

/**
 * Replace each segment's startMs/endMs with timestamps derived from
 * per-character alignment. Pure transform.
 *
 * Throws if the total char count of segments doesn't match the provided
 * char timestamp array — caller should fall back to original segments.
 */
export function applyAlignmentToSegments(
  segments: TranscriptSegment[],
  charTimestamps: CharTimestamp[]
): TranscriptSegment[] {
  const totalChars = segments.reduce((sum, s) => sum + Array.from(s.text).length, 0)
  if (totalChars !== charTimestamps.length) {
    throw new Error(
      `alignment: char count mismatch (segments=${totalChars}, aligned=${charTimestamps.length})`
    )
  }

  const out: TranscriptSegment[] = []
  let cursor = 0
  for (const seg of segments) {
    const segChars = Array.from(seg.text)
    if (segChars.length === 0) {
      out.push({ ...seg })
      continue
    }
    const start = charTimestamps[cursor].startMs
    const end = charTimestamps[cursor + segChars.length - 1].endMs
    out.push({ startMs: start, endMs: Math.max(start, end), text: seg.text })
    cursor += segChars.length
  }
  return out
}
