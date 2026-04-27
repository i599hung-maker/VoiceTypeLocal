/**
 * Streaming linear-interpolation resampler.
 *
 * Live transcribe pumps SoX chunks into Silero VAD frame-by-frame, but on
 * macOS SoX delivers 48kHz and Silero needs 16kHz. The push-to-talk path's
 * `WhisperManager.resampleLinear` only handles whole-buffer-at-once, which
 * can't preserve continuity across chunk boundaries — every chunk would have
 * a 1-sample discontinuity at its leading edge.
 *
 * This class keeps just enough state (the previous chunk's last sample, plus
 * the fractional phase of the next output sample) to produce a seamless
 * resampled stream when fed arbitrary-length input chunks.
 */
export class StreamingResampler {
  private readonly ratio: number
  /**
   * Source-sample index of the next output sample, expressed relative to the
   * START of the next process() call's input buffer. May be negative when the
   * carryover bridges into the previous chunk's last sample.
   */
  private nextSrcPos = 0
  private prevLast = 0
  private hasPrevLast = false

  constructor(fromRate: number, toRate: number) {
    if (fromRate <= 0 || toRate <= 0) {
      throw new Error(`Invalid sample rates: ${fromRate} → ${toRate}`)
    }
    this.ratio = fromRate / toRate
  }

  process(input: Float32Array): Float32Array {
    if (input.length === 0) return new Float32Array(0)
    if (this.ratio === 1) {
      this.prevLast = input[input.length - 1]
      this.hasPrevLast = true
      return input.slice()
    }

    const out: number[] = []
    let srcIdx = this.nextSrcPos
    while (srcIdx < input.length - 1) {
      const left = Math.floor(srcIdx)
      const right = left + 1
      const t = srcIdx - left

      const leftSample = left < 0
        ? (this.hasPrevLast ? this.prevLast : 0)
        : input[left]
      // right > left, so right >= 0 once srcIdx > -1; we guarded the upper
      // bound above.
      const rightSample = input[right]

      out.push(leftSample * (1 - t) + rightSample * t)
      srcIdx += this.ratio
    }

    // Translate srcIdx (current chunk frame) into the next chunk's frame.
    this.nextSrcPos = srcIdx - input.length
    this.prevLast = input[input.length - 1]
    this.hasPrevLast = true
    return Float32Array.from(out)
  }

  reset(): void {
    this.nextSrcPos = 0
    this.prevLast = 0
    this.hasPrevLast = false
  }
}
