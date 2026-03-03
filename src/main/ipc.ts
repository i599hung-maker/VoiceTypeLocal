import { ipcMain, BrowserWindow, app, shell, systemPreferences } from 'electron'
import { IPC } from '../shared/types'
import type {
  DictionaryEntry,
  AppSettingsData,
  WhisperModelName,
  WhisperModelProgress,
  WhisperModelStatus,
  StageTiming
} from '../shared/types'
import { StoreManager } from './store'
import { AudioRecorder } from './audio/recorder'
import { WhisperManager } from './transcription/whisper'
import { WhisperServerManager } from './transcription/whisper-server'
import { correctTranscription } from './llm/gemini'
import { transcribeWithOpenAI } from './transcription/openai-whisper'
import { transcribeWithGemini } from './transcription/gemini-asr'
import { pasteText } from './paster'

interface RegisterIpcHandlersOptions {
  onTriggerHotkeyChanged?: (hotkey: string) => void
  onShowStatusOverlayChanged?: (enabled: boolean) => void
  onRecordingStatusChanged?: (status: string) => void
  onSettingChanged?: (
    key: keyof AppSettingsData,
    value: unknown,
    settings: AppSettingsData
  ) => void
}

interface RecordingResult {
  ok?: true
  error?: string
}

export function registerIpcHandlers(
  store: StoreManager,
  whisperManager: WhisperManager,
  whisperServerManager: WhisperServerManager,
  getMainWindow: () => BrowserWindow | null,
  options?: RegisterIpcHandlersOptions
): { toggleRecording: () => Promise<void>; cancelRecording: () => Promise<RecordingResult> } {
  let recorder: AudioRecorder | null = null
  let isRecording = false

  const emitRecordingStatus = (status: string): void => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send(IPC.RECORDING_STATUS, status)
      }
    }
    options?.onRecordingStatusChanged?.(status)
  }

  const emitModelProgress = (payload: WhisperModelProgress): void => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send(IPC.MODEL_PROGRESS, payload)
      }
    }
  }

  const buildModelStatus = (): WhisperModelStatus => {
    const settings = store.getSettings()
    const customFolder = settings.customModelFolder || undefined
    const models = whisperManager.getManagedModelStatuses(customFolder)
    return {
      selectedModel: settings.whisperModel,
      selectedModelDownloaded: models.some(
        model => model.name === settings.whisperModel && model.downloaded
      ),
      modelDirectory: whisperManager.resolveModelDirectory(customFolder),
      models
    }
  }

  const ensureDownloadedSelectedModel = (): { settings: AppSettingsData; changed: boolean } => {
    const settings = store.getSettings()
    const customFolder = settings.customModelFolder || undefined
    const downloaded = whisperManager.getDownloadedManagedModels(customFolder)
    if (downloaded.length === 0 || downloaded.includes(settings.whisperModel)) {
      return { settings, changed: false }
    }

    const nextModel = downloaded[0]
    store.setSetting('whisperModel', nextModel)
    const nextSettings = store.getSettings()
    return { settings: nextSettings, changed: true }
  }

  const ensureMicrophoneAccess = async (): Promise<void> => {
    if (process.platform !== 'darwin') return

    const status = systemPreferences.getMediaAccessStatus('microphone')
    if (status === 'granted') return

    const openMicrophoneSettings = (): void => {
      void shell.openExternal(
        'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone'
      )
    }

    if (status === 'denied' || status === 'restricted') {
      openMicrophoneSettings()
      throw new Error(
        '麥克風權限目前為拒絕狀態，已為你開啟設定頁。請啟用 VoiceTypePro/Electron 後再試。'
      )
    }

    if (typeof systemPreferences.askForMediaAccess === 'function') {
      const granted = await systemPreferences.askForMediaAccess('microphone')
      if (granted) {
        return
      }
      openMicrophoneSettings()
    }

    throw new Error(
      '尚未授權麥克風，已為你開啟設定頁。請到「系統設定 > 隱私權與安全性 > 麥克風」啟用 VoiceTypePro/Electron 後再試。'
    )
  }

  const stopRecordingInternal = async (): Promise<void> => {
    if (!isRecording) return
    if (!recorder) {
      isRecording = false
      emitRecordingStatus('idle')
      return
    }
    const activeRecorder = recorder
    isRecording = false
    recorder = null
    await handleStopRecording(
      store,
      whisperManager,
      whisperServerManager,
      activeRecorder,
      getMainWindow,
      emitRecordingStatus
    )
  }

  const startRecordingInternal = async (): Promise<RecordingResult> => {
    if (isRecording) return { error: 'Already recording' }
    const win = getMainWindow()
    isRecording = true

    try {
      // Notify UI immediately so user sees feedback while SoX initializes
      emitRecordingStatus('preparing')

      await ensureMicrophoneAccess()
      recorder = new AudioRecorder()

      // Pipe audio levels to overlay visualizer
      recorder.onAudioLevel = (level: number) => {
        for (const win of BrowserWindow.getAllWindows()) {
          if (!win.isDestroyed()) {
            win.webContents.send(IPC.AUDIO_LEVEL, level)
          }
        }
      }

      // Wait until SoX is ready and first audio data arrives
      await recorder.startRecording()

      // Start was cancelled while initialization was still in progress.
      if (!isRecording) {
        try { await recorder.stopRecording() } catch { /* ignore */ }
        recorder = null
        return { error: 'Cancelled' }
      }

      // Notify UI only after audio is actually being captured
      emitRecordingStatus('recording')

      return { ok: true }
    } catch (error) {
      recorder = null
      isRecording = false
      const message = error instanceof Error ? error.message : String(error)
      console.error('VoiceTypePro: Start recording failed:', error)
      win?.webContents.send(IPC.TRANSCRIPTION_ERROR, message)
      emitRecordingStatus('idle')
      return { error: message }
    }
  }

  const cancelRecordingInternal = async (): Promise<RecordingResult> => {
    if (!isRecording) return { error: 'Not recording' }
    const activeRecorder = recorder
    recorder = null
    isRecording = false
    if (activeRecorder) {
      try { await activeRecorder.stopRecording() } catch { /* ignore */ }
    }
    emitRecordingStatus('idle')
    return { ok: true }
  }

  // --- Settings ---
  ipcMain.handle(IPC.GET_SETTINGS, () => store.getSettings())
  ipcMain.handle(IPC.SET_SETTING, (_event, key: string, value: unknown) => {
    store.setSetting(key as any, value as any)
    let currentSettings = store.getSettings()

    if (key === 'customModelFolder') {
      const normalized = ensureDownloadedSelectedModel()
      currentSettings = normalized.settings
      if (normalized.changed) {
        options?.onSettingChanged?.('whisperModel', currentSettings.whisperModel, currentSettings)
      }
    }

    if (key === 'triggerHotkey' && typeof value === 'string') {
      options?.onTriggerHotkeyChanged?.(value)
    }
    if (key === 'showStatusOverlay' && typeof value === 'boolean') {
      options?.onShowStatusOverlayChanged?.(value)
    }
    options?.onSettingChanged?.(
      key as keyof AppSettingsData,
      value,
      currentSettings
    )
  })

  // --- Dictionary ---
  ipcMain.handle(IPC.GET_DICTIONARY, () => store.getDictionary())
  ipcMain.handle(IPC.ADD_DICT_ENTRY, (_event, term: string, pronunciation: string, note: string) =>
    store.addDictEntry(term, pronunciation, note)
  )
  ipcMain.handle(IPC.UPDATE_DICT_ENTRY, (_event, entry: DictionaryEntry) =>
    store.updateDictEntry(entry)
  )
  ipcMain.handle(IPC.DELETE_DICT_ENTRY, (_event, id: string) => store.deleteDictEntry(id))

  // --- History ---
  ipcMain.handle(IPC.GET_HISTORY, () => store.getHistory())
  ipcMain.handle(IPC.DELETE_HISTORY, (_event, id: string) => store.deleteHistory(id))
  ipcMain.handle(IPC.CLEAR_HISTORY, () => store.clearHistory())
  ipcMain.handle(IPC.GET_AUDIO_DATA, async (_event, audioFileName: string) => {
    const data = await store.readAudioFile(audioFileName)
    return data.buffer
  })

  // --- Recording ---
  ipcMain.handle(IPC.START_RECORDING, startRecordingInternal)

  ipcMain.handle(IPC.STOP_RECORDING, async () => {
    if (!isRecording) return { error: 'Not recording' }
    await stopRecordingInternal()
    return { ok: true }
  })

  ipcMain.handle(IPC.CANCEL_RECORDING, cancelRecordingInternal)

  // --- Model ---
  ipcMain.handle(IPC.MODEL_STATUS, () => buildModelStatus())

  ipcMain.handle(IPC.MODEL_DOWNLOAD, async (_event, model: WhisperModelName) => {
    const settings = store.getSettings()
    const customFolder = settings.customModelFolder || undefined
    await whisperManager.downloadManagedModel(model, customFolder, progress => {
      emitModelProgress({ model, progress })
    })
    return buildModelStatus()
  })

  ipcMain.handle(IPC.MODEL_DELETE, async (_event, model: WhisperModelName) => {
    const settings = store.getSettings()
    const customFolder = settings.customModelFolder || undefined
    whisperManager.deleteManagedModel(model, customFolder)

    const normalized = ensureDownloadedSelectedModel()
    if (normalized.changed) {
      options?.onSettingChanged?.('whisperModel', normalized.settings.whisperModel, normalized.settings)
    } else if (settings.whisperModel === model) {
      // Force reload when active model file was removed.
      options?.onSettingChanged?.('whisperModel', settings.whisperModel, store.getSettings())
    }

    return buildModelStatus()
  })

  // --- API Test ---
  ipcMain.handle(IPC.TEST_GEMINI, async (_event, apiKey: string) => {
    try {
      const model = store.getSettings().llmModel || 'gemini-2.0-flash-lite'
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: 'Hi' }] }],
          generationConfig: { maxOutputTokens: 5 }
        }),
        signal: AbortSignal.timeout(10000)
      })
      if (!res.ok) return { ok: false, error: `HTTP ${res.status}` }
      return { ok: true }
    } catch (e) {
      return { ok: false, error: String(e) }
    }
  })

  ipcMain.handle(IPC.TEST_OPENAI, async (_event, apiKey: string) => {
    try {
      const res = await fetch('https://api.openai.com/v1/models/whisper-1', {
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.timeout(10000)
      })
      if (!res.ok) return { ok: false, error: `HTTP ${res.status}` }
      return { ok: true }
    } catch (e) {
      return { ok: false, error: String(e) }
    }
  })

  // --- App ---
  ipcMain.handle(IPC.GET_APP_INFO, () => ({
    version: app.getVersion(),
    platform: process.platform
  }))

  return {
    toggleRecording: async () => {
      if (isRecording) {
        await stopRecordingInternal()
        return
      }
      await startRecordingInternal()
    },
    cancelRecording: cancelRecordingInternal
  }
}

async function handleStopRecording(
  store: StoreManager,
  whisperManager: WhisperManager,
  whisperServerManager: WhisperServerManager,
  recorder: AudioRecorder,
  getMainWindow: () => BrowserWindow | null,
  emitRecordingStatus: (status: string) => void
): Promise<void> {
  const win = getMainWindow()
  emitRecordingStatus('processing')

  try {
    const { samples, durationSeconds, sampleRateHz } = await recorder.stopRecording()
    const settings = store.getSettings()

    // Generate WAV buffer for audio storage (and OpenAI API)
    const wavBuffer = whisperManager.float32ToWav(samples, sampleRateHz)

    // Transcribe via selected backend
    let rawText: string
    let modelLabel: string

    const asrStart = Date.now()

    if (settings.asrBackend === 'openai') {
      if (!settings.openaiApiKey) {
        throw new Error('請先在設定中填入 OpenAI API 金鑰。')
      }
      rawText = await transcribeWithOpenAI(wavBuffer, settings.openaiApiKey)
      modelLabel = 'openai-whisper-1'
    } else if (settings.asrBackend === 'gemini') {
      if (!settings.geminiApiKey) {
        throw new Error('請先在設定中填入 Gemini API 金鑰。')
      }
      const geminiWavBuffer = whisperManager.toWhisperWav(samples, sampleRateHz)
      rawText = await transcribeWithGemini(geminiWavBuffer, settings.geminiApiKey)
      modelLabel = 'gemini-2.5-flash-asr'
    } else {
      const modelPath = whisperManager.requireModelPath(
        settings.customModelFolder || undefined,
        settings.whisperModel
      )

      if (settings.useWhisperServer) {
        const whisperWavBuffer = whisperManager.toWhisperWav(samples, sampleRateHz)
        rawText = await whisperServerManager.transcribe(whisperWavBuffer, modelPath, settings)
        modelLabel = `${settings.whisperModel}-${settings.whisperComputeType}-server`
      } else {
        await whisperManager.loadModel(
          settings.customModelFolder || undefined,
          settings.whisperModel
        )
        rawText = await whisperManager.transcribe(samples, sampleRateHz, settings.whisperComputeType)
        modelLabel = `${settings.whisperModel}-${settings.whisperComputeType}`
      }
    }

    const asrMs = Date.now() - asrStart

    if (!rawText) {
      win?.webContents.send(
        IPC.TRANSCRIPTION_ERROR,
        '未辨識到語音內容。請靠近麥克風並提高音量後再試。'
      )
      emitRecordingStatus('idle')
      return
    }

    // LLM correction
    let correctedText = rawText
    let llmMs: number | null = null
    if (settings.isLLMCorrectionEnabled) {
      const llmStart = Date.now()
      const dictionary = store.getDictionary()
      correctedText = await correctTranscription(rawText, settings, dictionary)
      llmMs = Date.now() - llmStart
    }

    const timing: StageTiming = {
      asrMs,
      llmMs,
      totalMs: asrMs + (llmMs ?? 0)
    }

    // Save history with audio
    const llmModelUsed = settings.isLLMCorrectionEnabled ? (settings.llmModel || 'gemini-2.0-flash-lite') : null
    await store.addHistory(rawText, correctedText, durationSeconds, wavBuffer, modelLabel, timing, llmModelUsed)

    // Auto-paste
    await pasteText(correctedText)

    // Notify renderer
    win?.webContents.send(IPC.TRANSCRIPTION_RESULT, {
      rawText,
      correctedText,
      durationSeconds
    })
  } catch (error) {
    console.error('VoiceTypePro: Transcription failed:', error)
    win?.webContents.send(IPC.TRANSCRIPTION_ERROR, String(error))
  }

  emitRecordingStatus('idle')
}
