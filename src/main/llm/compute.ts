import type { AppSettingsData, WhisperComputeType } from '../../shared/types'

export interface LocalLlmComputeOptions {
  requestedComputeType: WhisperComputeType
  gpuLayers: 'max' | 0
}

export function resolveLocalLlmComputeOptions(
  settings: Pick<AppSettingsData, 'whisperComputeType'>,
  platform: NodeJS.Platform = process.platform
): LocalLlmComputeOptions {
  if (platform === 'win32') {
    return {
      requestedComputeType: settings.whisperComputeType,
      gpuLayers: settings.whisperComputeType === 'cuda' ? 'max' : 0
    }
  }

  // Preserve the existing macOS/Linux behavior: use the best available local
  // backend by default. The Windows CUDA switch is repurposed to control the
  // full local AI stack only on Windows builds.
  return {
    requestedComputeType: settings.whisperComputeType,
    gpuLayers: 'max'
  }
}
