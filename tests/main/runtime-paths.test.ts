import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { getBinaryPathCandidates } from '../../src/main/runtime-paths'

describe('getBinaryPathCandidates', () => {
  it('prefers app resources when packaged', () => {
    const candidates = getBinaryPathCandidates('node_modules/whisper-node/lib/whisper.cpp/server', {
      appPath: '/Applications/VoiceTypeLocal.app/Contents/Resources/app.asar',
      baseDir: '/Applications/VoiceTypeLocal.app/Contents/Resources/app.asar/out/main',
      cwd: '/Users/jared/VoiceTypeLocal',
      isPackaged: true,
      resourcesPath: '/Applications/VoiceTypeLocal.app/Contents/Resources'
    })

    expect(candidates[0]).toBe(
      join('/Applications/VoiceTypeLocal.app/Contents/Resources', 'app.asar.unpacked', 'node_modules/whisper-node/lib/whisper.cpp/server')
    )
    expect(candidates).toContain(
      join('/Applications/VoiceTypeLocal.app/Contents/Resources', 'node_modules/whisper-node/lib/whisper.cpp/server')
    )
  })

  it('falls back to workspace paths when unpackaged', () => {
    const candidates = getBinaryPathCandidates('node_modules/whisper-node/lib/whisper.cpp/main', {
      appPath: '/Users/jared/VoiceTypeLocal/out/main/index.cjs',
      baseDir: '/Users/jared/VoiceTypeLocal/out/main',
      cwd: '/Users/jared/VoiceTypeLocal',
      isPackaged: false,
      resourcesPath: '/Users/jared/VoiceTypeLocal/dist/resources'
    })

    expect(candidates).toEqual([
      join('/Users/jared/VoiceTypeLocal', 'node_modules/whisper-node/lib/whisper.cpp/main')
    ])
  })
})
