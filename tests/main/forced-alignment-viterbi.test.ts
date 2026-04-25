import { describe, it, expect } from 'vitest'
import { buildCtcTrellis, backtrackCtcTrellis } from '../../src/main/transcription/forced-alignment'

// 6 frames, vocab = [blank, A, B, C], target = "ABC"
// Posteriors are log-probs designed so that:
//   frames 0-1 emit A, frames 2-3 blank, frame 4 emits B, frame 5 emits C
function makePosteriors(): Float32Array {
  const T = 6, V = 4
  const m = new Float32Array(T * V).fill(Math.log(0.001))
  const set = (t: number, v: number, p: number) => { m[t * V + v] = Math.log(p) }
  set(0, 1, 0.9); set(1, 1, 0.9)         // A
  set(2, 0, 0.9); set(3, 0, 0.9)         // blank
  set(4, 2, 0.9)                          // B
  set(5, 3, 0.9)                          // C
  return m
}

describe('CTC Viterbi forced alignment', () => {
  it('aligns ABC to expected frames on a clean posterior matrix', () => {
    const posteriors = makePosteriors()
    const tokens = [1, 2, 3]  // A, B, C
    const blankId = 0
    const T = 6, V = 4

    const trellis = buildCtcTrellis(posteriors, T, V, tokens, blankId)
    const path = backtrackCtcTrellis(trellis, posteriors, T, V, tokens, blankId)

    // Expected: A at frame 0 (first emission), B at frame 4, C at frame 5
    expect(path).toEqual([0, 4, 5])
  })
})

describe('CTC Viterbi edge cases', () => {
  it('returns empty for empty tokens', () => {
    const t = buildCtcTrellis(new Float32Array(0), 0, 0, [], 0)
    expect(t.length).toBe(0)
  })

  it('handles single char text', () => {
    const V = 2
    const emission = new Float32Array([Math.log(0.5), Math.log(0.5), Math.log(0.1), Math.log(0.9)])
    const trellis = buildCtcTrellis(emission, 2, V, [1], 0)
    const path = backtrackCtcTrellis(trellis, emission, 2, V, [1], 0)
    expect(path).toEqual([0])
  })

  it('backtracking with empty inputs returns empty path', () => {
    const path = backtrackCtcTrellis(new Float32Array(0), new Float32Array(0), 0, 0, [], 0)
    expect(path).toEqual([])
  })
})
