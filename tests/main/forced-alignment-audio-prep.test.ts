import { describe, it, expect } from 'vitest'
import { wavBufferToFloat32 } from '../../src/main/transcription/forced-alignment'

function makeWavWithSamples(samples: number[]): Buffer {
  // Minimal 16-bit PCM mono 16kHz WAV
  const dataBytes = samples.length * 2
  const buf = Buffer.alloc(44 + dataBytes)
  buf.write('RIFF', 0)
  buf.writeUInt32LE(36 + dataBytes, 4)
  buf.write('WAVE', 8)
  buf.write('fmt ', 12)
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)         // PCM
  buf.writeUInt16LE(1, 22)         // mono
  buf.writeUInt32LE(16000, 24)     // sample rate
  buf.writeUInt32LE(32000, 28)     // byte rate
  buf.writeUInt16LE(2, 32)         // block align
  buf.writeUInt16LE(16, 34)        // bits/sample
  buf.write('data', 36)
  buf.writeUInt32LE(dataBytes, 40)
  for (let i = 0; i < samples.length; i++) buf.writeInt16LE(samples[i], 44 + i * 2)
  return buf
}

describe('wavBufferToFloat32', () => {
  it('converts int16 PCM to float32 in [-1, 1]', () => {
    const wav = makeWavWithSamples([0, 16384, -16384, 32767, -32768])
    const f = wavBufferToFloat32(wav)
    expect(f.length).toBe(5)
    expect(f[0]).toBeCloseTo(0, 5)
    expect(f[1]).toBeCloseTo(0.5, 2)
    expect(f[2]).toBeCloseTo(-0.5, 2)
    expect(f[3]).toBeCloseTo(1, 2)
    expect(f[4]).toBeCloseTo(-1, 2)
  })
})
