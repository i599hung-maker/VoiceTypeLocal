import { app } from 'electron'
import { appendFileSync, mkdirSync } from 'fs'
import { join } from 'path'
import type { AppSettingsData, DictionaryEntry } from '../../shared/types'
import { buildCorrectionPrompt } from './prompt'
import { resolveLocalLlmComputeOptions } from './compute'
import { getModelPath, isModelDownloaded, setLLMState } from './model-manager'

function logToFile(tag: string, payload: unknown): void {
  try {
    const dir = join(app.getPath('userData'), 'logs')
    mkdirSync(dir, { recursive: true })
    const file = join(dir, 'local-llm.log')
    const ts = new Date().toISOString()
    const body =
      payload instanceof Error
        ? `${payload.message}\n${payload.stack ?? ''}`
        : typeof payload === 'string'
          ? payload
          : JSON.stringify(payload, null, 2)
    appendFileSync(file, `[${ts}] ${tag}\n${body}\n\n`)
  } catch {
    /* ignore */
  }
}

// Types captured from node-llama-cpp without importing at module top level
// (package is ESM-only; main bundles as CJS → must use dynamic import).
type LlamaCppModule = typeof import('node-llama-cpp')
type LlamaModelInstance = Awaited<ReturnType<LlamaCppModule['Llama']['prototype']['loadModel']>>
type LlamaContextInstance = Awaited<ReturnType<LlamaModelInstance['createContext']>>
type LlamaContextSequence = ReturnType<LlamaContextInstance['getSequence']>
type LlamaChatSessionInstance = InstanceType<LlamaCppModule['LlamaChatSession']>

let llamaModulePromise: Promise<LlamaCppModule> | null = null
let modelPromise: Promise<LlamaModelInstance> | null = null
let loadedModel: LlamaModelInstance | null = null
let loadedContext: LlamaContextInstance | null = null
let loadedComputeType: AppSettingsData['whisperComputeType'] | null = null

// Cached session keyed by system prompt to reuse prefill of the (large) system prompt.
let cachedSession: LlamaChatSessionInstance | null = null
let cachedSequence: LlamaContextSequence | null = null
let cachedSystemPrompt: string | undefined = undefined
let sessionInUse = false

export function getLocalLlmRuntimeStatus(): {
  loaded: boolean
  effectiveComputeType: AppSettingsData['whisperComputeType'] | null
} {
  return {
    loaded: loadedModel !== null,
    effectiveComputeType: loadedComputeType
  }
}

async function getLlamaModule(): Promise<LlamaCppModule> {
  if (!llamaModulePromise) {
    llamaModulePromise = import('node-llama-cpp')
  }
  return llamaModulePromise
}

async function ensureModelLoaded(settings: AppSettingsData): Promise<{
  mod: LlamaCppModule
  model: LlamaModelInstance
  context: LlamaContextInstance
}> {
  const mod = await getLlamaModule()
  const compute = resolveLocalLlmComputeOptions(settings)

  if (!isModelDownloaded()) {
    throw new Error('本地 LLM 模型尚未下載，請到設定 → LLM 修正下載 Gemma 4 E4B。')
  }

  if (loadedComputeType !== null && loadedComputeType !== compute.requestedComputeType) {
    logToFile('computeMode:reload', {
      from: loadedComputeType,
      to: compute.requestedComputeType
    })
    await disposeLocalLLM()
  }

  if (!modelPromise) {
    setLLMState('loading')
    modelPromise = (async () => {
      logToFile('loadModel:start', {
        modelPath: getModelPath(),
        resourcesPath: process.resourcesPath,
        execPath: process.execPath,
        platform: process.platform,
        arch: process.arch,
        isPackaged: app.isPackaged,
        requestedComputeType: compute.requestedComputeType,
        gpuLayers: compute.gpuLayers
      })
      // Prefer the local build (b8849 with gemma4 support) over the prebuilt
      // (b8390 without gemma4). In Electron+asar the default build mode is
      // "never", which silently falls back to prebuilt; "lastBuild" reads
      // llama/lastBuild.json and loads the compiled-locally binary.
      const llama = await mod.getLlama('lastBuild', {
        logLevel: mod.LlamaLogLevel.debug,
        logger: (level, message) => {
          logToFile(`llama.cpp[${level}]`, message)
        }
      }).catch(async err => {
        logToFile('getLlama:lastBuild:error', err)
        // Fallback to auto (prebuilt) if lastBuild unavailable.
        return mod.getLlama({
          gpu: 'auto',
          logLevel: mod.LlamaLogLevel.debug,
          logger: (level, message) => {
            logToFile(`llama.cpp[${level}]`, message)
          }
        }).catch(err2 => {
          logToFile('getLlama:auto:error', err2)
          throw err2
        })
      })
      logToFile('getLlama:ok', { gpu: llama.gpu, supportsGpuOffloading: llama.supportsGpuOffloading })
      const model = await llama.loadModel({
        modelPath: getModelPath(),
        gpuLayers: compute.gpuLayers
      }).catch(err => {
        logToFile('loadModel:error', err)
        throw err
      })
      logToFile('loadModel:ok', {
        requestedComputeType: compute.requestedComputeType,
        gpuLayers: model.gpuLayers
      })
      loadedModel = model
      loadedComputeType = compute.requestedComputeType
      setLLMState('ready')
      return model
    })().catch(err => {
      modelPromise = null
      loadedComputeType = null
      const msg = err instanceof Error ? err.message : String(err)
      setLLMState('error', `模型載入失敗：${msg}`)
      throw err
    })
  }

  const model = await modelPromise

  if (!loadedContext) {
    loadedContext = await model.createContext({
      flashAttention: true
    }).catch(err => {
      logToFile('createContext:error', err)
      throw err
    })
  }

  return { mod, model, context: loadedContext }
}

export async function correctTranscriptionLocal(
  rawText: string,
  settings: AppSettingsData,
  dictionary: DictionaryEntry[]
): Promise<string> {
  if (!rawText) return rawText

  let resolved: { mod: LlamaCppModule; context: LlamaContextInstance }
  try {
    const { mod, context } = await ensureModelLoaded(settings)
    resolved = { mod, context }
  } catch (error) {
    console.error('VoiceTypePro: local LLM unavailable:', error)
    return rawText
  }

  const { mod, context } = resolved

  const activePreset = settings.isCustomPromptMode
    ? settings.customPromptPresets.find(p => p.id === settings.activeCustomPromptPresetId)
        ?? settings.customPromptPresets[0]
    : null

  let systemPrompt: string | undefined
  let userMessage: string

  if (activePreset?.prompt) {
    systemPrompt = undefined
    userMessage = `${activePreset.prompt}\n原始文字：「${rawText}」`
  } else {
    const prompt = buildCorrectionPrompt(rawText, settings, dictionary)
    systemPrompt = prompt.system
    userMessage = prompt.user
  }

  // Serialize calls — the cached session/sequence isn't concurrency-safe.
  if (sessionInUse) {
    console.warn('VoiceTypePro: local LLM busy, skipping concurrent call')
    return rawText
  }
  sessionInUse = true

  try {
    // Reuse cached session when system prompt is unchanged — keeps the system
    // prompt's KV cache prefix hot, so only the user message gets prefilled.
    if (cachedSession && cachedSystemPrompt === systemPrompt) {
      cachedSession.resetChatHistory()
    } else {
      if (cachedSequence) {
        try { cachedSequence.dispose() } catch { /* ignore */ }
      }
      cachedSequence = context.getSequence()
      cachedSession = new mod.LlamaChatSession({
        contextSequence: cachedSequence,
        systemPrompt
      })
      cachedSystemPrompt = systemPrompt
    }

    const answer = await cachedSession.prompt(userMessage, {
      temperature: 0.3,
      maxTokens: Math.max(rawText.length * 3, 256)
    })

    const trimmed = (answer ?? '').trim()
    return trimmed || rawText
  } catch (error) {
    console.error('VoiceTypePro: local LLM inference failed:', error)
    // Nuke the cached session on error — its state may be corrupted.
    if (cachedSequence) {
      try { cachedSequence.dispose() } catch { /* ignore */ }
    }
    cachedSession = null
    cachedSequence = null
    cachedSystemPrompt = undefined
    return rawText
  } finally {
    sessionInUse = false
  }
}

export async function disposeLocalLLM(): Promise<void> {
  if (cachedSequence) {
    try { cachedSequence.dispose() } catch { /* ignore */ }
  }
  cachedSession = null
  cachedSequence = null
  cachedSystemPrompt = undefined
  try {
    if (loadedContext) await loadedContext.dispose()
  } catch { /* ignore */ }
  try {
    if (loadedModel) await loadedModel.dispose()
  } catch { /* ignore */ }
  loadedContext = null
  loadedModel = null
  loadedComputeType = null
  modelPromise = null
}

export function onLocalModelFileChanged(): void {
  // Force reload next time (e.g., after delete/redownload)
  void disposeLocalLLM()
}

export function onLocalLlmConfigChanged(): void {
  void disposeLocalLLM()
}
