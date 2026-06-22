import { describe, it, expect } from 'vitest'
import { StreamingResampler } from '../../src/main/audio/resampler'

describe('StreamingResampler', () => {
  it('passes through when input rate equals output rate', () => {
    const r = new StreamingResampler(16_000, 16_000)
    const input = new Float32Array([0.1, 0.2, 0.3, 0.4])
    const out = r.process(input)
    expect(out.length).toBe(4)
    for (let i = 0; i < 4; i++) {
      expect(out[i]).toBeCloseTo(input[i], 5)
    }
  })

  it('downsamples 48kHz → 16kHz at 3:1 ratio', () => {
    const r = new StreamingResampler(48_000, 16_000)
    // 6 samples at 48kHz → 2 samples at 16kHz (positions 0 and 3 picked).
    const input = new Float32Array([0, 0.1, 0.2, 0.3, 0.4, 0.5])
    const out = r.process(input)
    expect(out.length).toBe(2)
    expect(out[0]).toBeCloseTo(0, 5)
    expect(out[1]).toBeCloseTo(0.3, 5)
  })

  it('preserves continuity across chunk boundaries (48k → 16k)', () => {
    // Feed 4-sample chunks (length not a multiple of 3) so the cursor
    // accumulates fractional carryover. The concatenated output must equal
    // resampling the joined input as one buffer.
    const all = new Float32Array(24)
    for (let i = 0; i < all.length; i++) all[i] = i / 24
    const oneShot = new StreamingResampler(48_000, 16_000)
    const expected = oneShot.process(all)

    const streaming = new StreamingResampler(48_000, 16_000)
    const out: number[] = []
    for (let i = 0; i < all.length; i += 4) {
      const chunk = all.slice(i, i + 4)
      for (const s of streaming.process(chunk)) out.push(s)
    }

    // Streaming should produce the same total count (within a small tolerance
    // for boundary off-by-one) and matching values for the overlap.
    expect(Math.abs(out.length - expected.length)).toBeLessThanOrEqual(1)
    const compareLen = Math.min(out.length, expected.length)
    for (let i = 0; i < compareLen; i++) {
      expect(out[i]).toBeCloseTo(expected[i], 4)
    }
  })

  it('resets state cleanly', () => {
    const r = new StreamingResampler(48_000, 16_000)
    r.process(new Float32Array([0.5, 0.5, 0.5, 0.5]))
    r.reset()
    const out = r.process(new Float32Array([0.1, 0.2, 0.3, 0.4, 0.5, 0.6]))
    expect(out[0]).toBeCloseTo(0.1, 5)  // First sample uses no carryover after reset
  })

  it('handles empty input gracefully', () => {
    const r = new StreamingResampler(48_000, 16_000)
    const out = r.process(new Float32Array(0))
    expect(out.length).toBe(0)
  })

  it('rejects invalid sample rates', () => {
    expect(() => new StreamingResampler(0, 16_000)).toThrow()
    expect(() => new StreamingResampler(16_000, -1)).toThrow()
  })
})
