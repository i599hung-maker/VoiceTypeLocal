import { existsSync } from 'fs'
import { join } from 'path'
import type { WhisperComputeType } from '../../shared/types'
import { getBinaryPathCandidates, type BinaryPathContext } from '../runtime-paths'

export type WhisperBinaryKind = 'main' | 'server'
export type WhisperBinaryVariant = 'cpu' | 'cuda' | 'legacy'

export interface ResolvedWhisperBinary {
  path: string
  effectiveComputeType: WhisperComputeType
  variant: WhisperBinaryVariant
}

const WINDOWS_VARIANT_ROOT = 'node_modules/whisper-node/lib/whisper.cpp/dist/windows'
const LEGACY_WHISPER_ROOT = 'node_modules/whisper-node/lib/whisper.cpp'

function getWindowsVariantRelativePath(kind: WhisperBinaryKind, variant: Exclude<WhisperBinaryVariant, 'legacy'>): string {
  return `${WINDOWS_VARIANT_ROOT}/${variant}/${kind}.exe`
}

function getLegacyRelativePath(kind: WhisperBinaryKind, platform: NodeJS.Platform): string {
  const ext = platform === 'win32' ? '.exe' : ''
  return `${LEGACY_WHISPER_ROOT}/${kind}${ext}`
}

function getWindowsNvidiaProbePaths(systemRoot: string): string[] {
  return [
    join(systemRoot, 'System32', 'nvcuda.dll'),
    join(systemRoot, 'System32', 'nvml.dll')
  ]
}

export function hasWindowsNvidiaDriver(
  fileExists: (path: string) => boolean = existsSync,
  systemRoot: string = process.env.SystemRoot ?? 'C:\\Windows'
): boolean {
  return getWindowsNvidiaProbePaths(systemRoot).some(fileExists)
}

export function resolveWhisperBinary(
  kind: WhisperBinaryKind,
  requestedComputeType: WhisperComputeType,
  context: BinaryPathContext,
  options?: {
    fileExists?: (path: string) => boolean
    systemRoot?: string
    platform?: NodeJS.Platform
  }
): ResolvedWhisperBinary {
  const fileExists = options?.fileExists ?? existsSync
  const platform = options?.platform ?? process.platform
  const systemRoot = options?.systemRoot ?? process.env.SystemRoot ?? 'C:\\Windows'

  const findExisting = (relativePath: string): string | null =>
    getBinaryPathCandidates(relativePath, context).find(fileExists) ?? null

  if (platform === 'win32') {
    const variantsToTry: Array<Exclude<WhisperBinaryVariant, 'legacy'>> =
      requestedComputeType === 'cuda' && hasWindowsNvidiaDriver(fileExists, systemRoot)
        ? ['cuda', 'cpu']
        : ['cpu']

    for (const variant of variantsToTry) {
      const path = findExisting(getWindowsVariantRelativePath(kind, variant))
      if (path) {
        return {
          path,
          effectiveComputeType: variant === 'cuda' ? 'cuda' : 'cpu',
          variant
        }
      }
    }
  }

  const legacyPath = findExisting(getLegacyRelativePath(kind, platform))
  if (!legacyPath) {
    throw new Error(`找不到 whisper.cpp ${kind} 執行檔，請重新安裝依賴後再試。`)
  }

  return {
    path: legacyPath,
    effectiveComputeType: requestedComputeType,
    variant: 'legacy'
  }
}
