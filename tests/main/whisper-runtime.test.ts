import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { resolveWhisperBinary, hasWindowsNvidiaDriver } from '../../src/main/transcription/whisper-runtime'

const context = {
  appPath: 'F:/VoiceTypeLocal/out/main/index.cjs',
  baseDir: 'F:/VoiceTypeLocal/out/main',
  cwd: 'F:/VoiceTypeLocal',
  isPackaged: false,
  resourcesPath: 'F:/VoiceTypeLocal/dist/resources'
}

describe('hasWindowsNvidiaDriver', () => {
  it('returns true when nvcuda.dll exists', () => {
    const existing = new Set([join('C:\\Windows', 'System32', 'nvcuda.dll')])
    expect(hasWindowsNvidiaDriver(path => existing.has(path), 'C:\\Windows')).toBe(true)
  })

  it('returns false when NVIDIA driver files are absent', () => {
    expect(hasWindowsNvidiaDriver(() => false, 'C:\\Windows')).toBe(false)
  })
})

describe('resolveWhisperBinary', () => {
  it('prefers the CUDA variant on Windows when requested and NVIDIA is present', () => {
    const existing = new Set([
      join('C:\\Windows', 'System32', 'nvcuda.dll'),
      join('F:/VoiceTypeLocal', 'node_modules/whisper-node/lib/whisper.cpp/dist/windows/cuda/main.exe')
    ])

    const resolved = resolveWhisperBinary('main', 'cuda', context, {
      platform: 'win32',
      systemRoot: 'C:\\Windows',
      fileExists: path => existing.has(path)
    })

    expect(resolved).toEqual({
      path: join('F:/VoiceTypeLocal', 'node_modules/whisper-node/lib/whisper.cpp/dist/windows/cuda/main.exe'),
      effectiveComputeType: 'cuda',
      variant: 'cuda'
    })
  })

  it('falls back to the CPU variant on Windows when CUDA was requested without NVIDIA', () => {
    const existing = new Set([
      join('F:/VoiceTypeLocal', 'node_modules/whisper-node/lib/whisper.cpp/dist/windows/cpu/server.exe')
    ])

    const resolved = resolveWhisperBinary('server', 'cuda', context, {
      platform: 'win32',
      systemRoot: 'C:\\Windows',
      fileExists: path => existing.has(path)
    })

    expect(resolved).toEqual({
      path: join('F:/VoiceTypeLocal', 'node_modules/whisper-node/lib/whisper.cpp/dist/windows/cpu/server.exe'),
      effectiveComputeType: 'cpu',
      variant: 'cpu'
    })
  })

  it('falls back to the legacy root binaries when variant folders are unavailable', () => {
    const existing = new Set([
      join('F:/VoiceTypeLocal', 'node_modules/whisper-node/lib/whisper.cpp/main.exe')
    ])

    const resolved = resolveWhisperBinary('main', 'cpu', context, {
      platform: 'win32',
      systemRoot: 'C:\\Windows',
      fileExists: path => existing.has(path)
    })

    expect(resolved).toEqual({
      path: join('F:/VoiceTypeLocal', 'node_modules/whisper-node/lib/whisper.cpp/main.exe'),
      effectiveComputeType: 'cpu',
      variant: 'legacy'
    })
  })
})
