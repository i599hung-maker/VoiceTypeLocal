/**
 * Pure functions for CTC forced alignment.
 * No Electron / fs / ONNX dependencies → unit-testable in isolation.
 */

const NEG_INF = -1e30  // Float32 won't survive -Infinity in arithmetic

/**
 * Build the Viterbi trellis for CTC forced alignment.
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
