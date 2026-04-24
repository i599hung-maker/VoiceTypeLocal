import { app } from 'electron'
import { existsSync, readFileSync } from 'fs'
import { dirname, join } from 'path'
import type { AppSettingsData, ComputeDiagnostics } from '../shared/types'
import { resolveLocalLlmComputeOptions } from './llm/compute'
import { getLocalLlmRuntimeStatus } from './llm/local-llm'
import { getLocalLLMStatus } from './llm/model-manager'
import { getBinaryPathCandidates, type BinaryPathContext } from './runtime-paths'
import type { WhisperServerManager } from './transcription/whisper-server'
import { hasWindowsNvidiaDriver, resolveWhisperBinary } from './transcription/whisper-runtime'

function getBinaryPathContext(): BinaryPathContext {
  return {
    appPath: app.getAppPath(),
    baseDir: __dirname,
    cwd: process.cwd(),
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath
  }
}

function findExistingBinaryPath(relativePath: string, context: BinaryPathContext): string | null {
  return getBinaryPathCandidates(relativePath, context).find(existsSync) ?? null
}

function resolveLlamaLastBuildInfo(context: BinaryPathContext): {
  gpu: string | null
  lastBuildPath: string | null
} {
  const lastBuildPath = findExistingBinaryPath('node_modules/node-llama-cpp/llama/lastBuild.json', context)
  if (!lastBuildPath) {
    return {
      gpu: null,
      lastBuildPath: null
    }
  }

  try {
    const info = JSON.parse(readFileSync(lastBuildPath, 'utf8')) as { folderName?: string }
    if (!info.folderName) {
      return {
        gpu: null,
        lastBuildPath
      }
    }

    const metadataCandidates = [
      join(dirname(lastBuildPath), 'localBuilds', info.folderName, 'Release', '_nlcBuildMetadata.json'),
      join(dirname(lastBuildPath), 'localBuilds', info.folderName, '_nlcBuildMetadata.json')
    ]
    const metadataPath = metadataCandidates.find(existsSync)
    if (!metadataPath) {
      return {
        gpu: null,
        lastBuildPath
      }
    }

    const metadata = JSON.parse(readFileSync(metadataPath, 'utf8')) as {
      buildOptions?: { gpu?: boolean | string }
    }

    const gpuValue = metadata.buildOptions?.gpu
    return {
      gpu: gpuValue === false ? 'cpu' : typeof gpuValue === 'string' ? gpuValue : null,
      lastBuildPath: metadataPath
    }
  } catch {
    return {
      gpu: null,
      lastBuildPath
    }
  }
}

function summarizeDiagnostics(input: {
  platform: NodeJS.Platform
  requestedComputeType: AppSettingsData['whisperComputeType']
  nvidiaDriverPresent: boolean
  whisperEffectiveComputeType: AppSettingsData['whisperComputeType']
  localLlmBuildMatchesRequested: boolean
  localLlmRuntimeComputeType: AppSettingsData['whisperComputeType'] | null
  whisperRuntimeComputeType: AppSettingsData['whisperComputeType'] | null
}): { cudaLikelyActive: boolean; needsReload: boolean; summary: string } {
  if (input.platform !== 'win32') {
    return {
      cudaLikelyActive: false,
      needsReload: false,
      summary: '目前只提供 Windows CUDA 診斷。'
    }
  }

  if (input.requestedComputeType === 'cpu') {
    return {
      cudaLikelyActive: false,
      needsReload: false,
      summary: input.nvidiaDriverPresent
        ? '目前設定為 CPU；即使偵測到 NVIDIA，這次也不會啟用 CUDA。'
        : '目前設定為 CPU，未要求啟用 CUDA。'
    }
  }

  if (!input.nvidiaDriverPresent) {
    return {
      cudaLikelyActive: false,
      needsReload: false,
      summary: '未偵測到 NVIDIA driver，Whisper 會退回 CPU，LLM 也無法使用 CUDA。'
    }
  }

  if (input.whisperEffectiveComputeType !== 'cuda') {
    return {
      cudaLikelyActive: false,
      needsReload: false,
      summary: 'Whisper 目前找不到可用的 CUDA binary，這次會退回 CPU。'
    }
  }

  if (!input.localLlmBuildMatchesRequested) {
    return {
      cudaLikelyActive: false,
      needsReload: false,
      summary: 'Whisper 可用 CUDA，但本地 LLM 目前不是 CUDA build。'
    }
  }

  const activeRuntimeComputeTypes = [input.localLlmRuntimeComputeType, input.whisperRuntimeComputeType].filter(Boolean)
  const needsReload = activeRuntimeComputeTypes.some(type => type !== 'cuda')

  return {
    cudaLikelyActive: true,
    needsReload,
    summary: needsReload
      ? 'CUDA 條件已就緒；重啟程式或重載 AI 引擎後會完整套用。'
      : 'CUDA 已就緒，目前執行中的 Whisper / LLM 也已切到 GPU。'
  }
}

export function getComputeDiagnostics(
  settings: Pick<AppSettingsData, 'whisperComputeType'>,
  whisperServerManager: WhisperServerManager
): ComputeDiagnostics {
  const platform = process.platform
  const context = getBinaryPathContext()
  const nvidiaDriverPresent = platform === 'win32' ? hasWindowsNvidiaDriver() : false
  const whisperMain = resolveWhisperBinary('main', settings.whisperComputeType, context)
  const whisperServer = resolveWhisperBinary('server', settings.whisperComputeType, context)
  const localLlmStatus = getLocalLLMStatus()
  const localLlmCompute = resolveLocalLlmComputeOptions(settings, platform)
  const localLlmRuntime = getLocalLlmRuntimeStatus()
  const whisperRuntime = whisperServerManager.getRuntimeStatus()
  const llamaLastBuild = resolveLlamaLastBuildInfo(context)

  const localLlmBuildMatchesRequested =
    settings.whisperComputeType === 'cuda'
      ? llamaLastBuild.gpu === 'cuda'
      : llamaLastBuild.gpu !== null

  const summary = summarizeDiagnostics({
    platform,
    requestedComputeType: settings.whisperComputeType,
    nvidiaDriverPresent,
    whisperEffectiveComputeType: whisperMain.effectiveComputeType,
    localLlmBuildMatchesRequested,
    localLlmRuntimeComputeType: localLlmRuntime.effectiveComputeType,
    whisperRuntimeComputeType: whisperRuntime.effectiveComputeType
  })

  return {
    platform,
    requestedComputeType: settings.whisperComputeType,
    nvidiaDriverPresent,
    cudaLikelyActive: summary.cudaLikelyActive,
    needsReload: summary.needsReload,
    summary: summary.summary,
    whisper: {
      requestedComputeType: settings.whisperComputeType,
      mainBinaryPath: whisperMain.path,
      mainBinaryVariant: whisperMain.variant,
      mainEffectiveComputeType: whisperMain.effectiveComputeType,
      serverBinaryPath: whisperServer.path,
      serverBinaryVariant: whisperServer.variant,
      serverEffectiveComputeType: whisperServer.effectiveComputeType,
      runtime: whisperRuntime
    },
    localLlm: {
      requestedComputeType: localLlmCompute.requestedComputeType,
      gpuLayers: localLlmCompute.gpuLayers,
      modelDownloaded: localLlmStatus.state === 'ready',
      modelPath: localLlmStatus.modelPath,
      lastBuildGpu: llamaLastBuild.gpu,
      lastBuildPath: llamaLastBuild.lastBuildPath,
      buildMatchesRequested: localLlmBuildMatchesRequested,
      runtime: localLlmRuntime
    }
  }
}
