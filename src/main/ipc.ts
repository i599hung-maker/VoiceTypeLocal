import { ipcMain, BrowserWindow, app, dialog, shell, systemPreferences } from 'electron'
import { writeFile } from 'fs/promises'
import { statSync } from 'fs'
import { basename, extname } from 'path'
import { IPC, LOCAL_LLM_MODEL_ID } from '../shared/types'
import type {
  DictionaryEntry,
  AppSettingsData,
  FileTranscribeOptions,
  FileTranscribePickResult,
  FileTranscribeQueueStatus,
  FileTranscriptionRecord,
  QueuedFileItem,
  WhisperModelName,
  WhisperModelProgress,
  WhisperModelStatus,
  StageTiming
} from '../shared/types'
import { StoreManager } from './store'
import { AudioRecorder } from './audio/recorder'
import { WhisperManager } from './transcription/whisper'
import { WhisperServerManager } from './transcription/whisper-server'
import { FileTranscriptionManager } from './transcription/file-transcription'
import { ForcedAlignerManager } from './transcription/forced-aligner'
import { correctTranscriptionLocal, onLocalModelFileChanged } from './llm/local-llm'
import {
  getLocalLLMStatus,
  downloadLocalLLMModel,
  cancelLocalLLMDownload,
  deleteLocalLLMModel
} from './llm/model-manager'
import { pasteText } from './paster'
import { getComputeDiagnostics } from './compute-diagnostics'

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

  const forcedAligner = new ForcedAlignerManager()

  const fileTranscriptionManager = new FileTranscriptionManager(
    store,
    whisperManager,
    forcedAligner,
    getMainWindow
  )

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

  // --- Alignment model (wav2vec2-CTC for forced alignment) ---
  ipcMain.handle(IPC.ALIGNMENT_MODEL_STATUS, () => forcedAligner.getStatus())

  ipcMain.handle(IPC.ALIGNMENT_MODEL_DOWNLOAD, async () => {
    return forcedAligner.download(status => {
      const win = getMainWindow()
      if (win && !win.isDestroyed()) {
        win.webContents.send(IPC.ALIGNMENT_MODEL_PROGRESS, status)
      }
    })
  })

  ipcMain.handle(IPC.ALIGNMENT_MODEL_CANCEL_DOWNLOAD, () => {
    forcedAligner.cancelDownload()
    return forcedAligner.getStatus()
  })

  ipcMain.handle(IPC.ALIGNMENT_MODEL_DELETE, () => {
    forcedAligner.delete()
    return forcedAligner.getStatus()
  })

  // --- Local LLM (Gemma 4 E4B) ---
  ipcMain.handle(IPC.LOCAL_LLM_STATUS, () => getLocalLLMStatus())

  ipcMain.handle(IPC.LOCAL_LLM_DOWNLOAD, async () => {
    return downloadLocalLLMModel()
  })

  ipcMain.handle(IPC.LOCAL_LLM_CANCEL_DOWNLOAD, () => {
    cancelLocalLLMDownload()
    return getLocalLLMStatus()
  })

  ipcMain.handle(IPC.LOCAL_LLM_DELETE, () => {
    onLocalModelFileChanged()
    return deleteLocalLLMModel()
  })
  ipcMain.handle(IPC.COMPUTE_DIAGNOSTICS, () => {
    return getComputeDiagnostics(store.getSettings(), whisperServerManager)
  })

  // --- File transcription (upload audio/video file) ---
  ipcMain.handle(IPC.FILE_TRANSCRIBE_PICK, async (): Promise<FileTranscribePickResult | null> => {
    const win = getMainWindow()
    const result = await dialog.showOpenDialog(win ?? undefined as unknown as BrowserWindow, {
      title: '選擇音訊或影片檔',
      properties: ['openFile', 'multiSelections'],
      filters: [
        {
          name: '音訊/影片',
          extensions: [
            'mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'opus', 'wma',
            'mp4', 'mov', 'mkv', 'webm', 'avi', 'm4v', '3gp'
          ]
        },
        { name: '所有檔案', extensions: ['*'] }
      ]
    })
    if (result.canceled || result.filePaths.length === 0) return null
    const filePath = result.filePaths[0]
    const sizeBytes = statSync(filePath).size
    return {
      path: filePath,
      fileName: basename(filePath),
      sizeBytes
    }
  })

  ipcMain.handle(IPC.FILE_TRANSCRIBE_PICK_MULTI, async (): Promise<FileTranscribePickResult[]> => {
    const win = getMainWindow()
    const result = await dialog.showOpenDialog(win ?? undefined as unknown as BrowserWindow, {
      title: '選擇一個或多個音訊/影片檔',
      properties: ['openFile', 'multiSelections'],
      filters: [
        {
          name: '音訊/影片',
          extensions: [
            'mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'opus', 'wma',
            'mp4', 'mov', 'mkv', 'webm', 'avi', 'm4v', '3gp'
          ]
        },
        { name: '所有檔案', extensions: ['*'] }
      ]
    })
    if (result.canceled || result.filePaths.length === 0) return []
    return result.filePaths.map(fp => ({
      path: fp,
      fileName: basename(fp),
      sizeBytes: statSync(fp).size
    }))
  })

  ipcMain.handle(
    IPC.FILE_TRANSCRIBE_START,
    async (_event, inputPath: string, transcribeOptions: FileTranscribeOptions) => {
      if (typeof inputPath !== 'string' || !inputPath) {
        throw new Error('未提供檔案路徑')
      }
      const jobId = fileTranscriptionManager.start(inputPath, transcribeOptions)
      return { jobId }
    }
  )

  ipcMain.handle(IPC.FILE_TRANSCRIBE_CANCEL, (_event, jobId?: string) => {
    return { cancelled: fileTranscriptionManager.cancel(jobId) }
  })

  ipcMain.handle(IPC.FILE_TRANSCRIBE_ACTIVE, () => fileTranscriptionManager.getActive())

  ipcMain.handle(IPC.FILE_TRANSCRIBE_APPLY_LLM, (_event, recordId: string) => {
    const jobId = fileTranscriptionManager.startLLMCorrection(recordId)
    return { jobId }
  })

  ipcMain.handle(IPC.FILE_TRANSCRIBE_GET_AUDIO, async (_event, audioFileName: string) => {
    const data = await store.readFileTranscriptionAudio(audioFileName)
    return data.buffer
  })

  ipcMain.handle(IPC.FILE_TRANSCRIBE_LIST, () => store.getFileTranscriptions())
  ipcMain.handle(IPC.FILE_TRANSCRIBE_GET, (_event, id: string) => store.getFileTranscription(id))
  ipcMain.handle(IPC.FILE_TRANSCRIBE_DELETE, (_event, id: string) => {
    store.deleteFileTranscription(id)
    return store.getFileTranscriptions()
  })
  ipcMain.handle(IPC.FILE_TRANSCRIBE_CLEAR, () => {
    store.clearFileTranscriptions()
    return store.getFileTranscriptions()
  })

  ipcMain.handle(
    IPC.FILE_TRANSCRIBE_EXPORT,
    async (
      _event,
      record: FileTranscriptionRecord,
      format: 'txt' | 'srt' | 'md'
    ): Promise<{ path: string } | null> => {
      const win = getMainWindow()
      const defaultName = buildExportFileName(record.sourceFileName, format)
      const result = await dialog.showSaveDialog(win ?? undefined as unknown as BrowserWindow, {
        title: '匯出逐字稿',
        defaultPath: defaultName,
        filters: [{ name: format.toUpperCase(), extensions: [format] }]
      })
      if (result.canceled || !result.filePath) return null
      const content = renderExportContent(record, format)
      await writeFile(result.filePath, content, 'utf8')
      return { path: result.filePath }
    }
  )

  // --- Multi-file queue ---
  ipcMain.handle(
    IPC.FILE_TRANSCRIBE_ENQUEUE_MULTI,
    (
      _event,
      files: Array<{ path: string; fileName: string; sizeBytes: number }>,
      transcribeOptions: FileTranscribeOptions
    ): { items: QueuedFileItem[] } => {
      const items = fileTranscriptionManager.enqueueMulti(files, transcribeOptions)
      return { items }
    }
  )

  ipcMain.handle(
    IPC.FILE_TRANSCRIBE_QUEUE_STATUS,
    (): FileTranscribeQueueStatus => fileTranscriptionManager.getQueueStatus()
  )

  ipcMain.handle(
    IPC.FILE_TRANSCRIBE_QUEUE_REMOVE,
    (_event, queueId: string): { removed: boolean } => ({
      removed: fileTranscriptionManager.removeFromQueue(queueId)
    })
  )

  ipcMain.handle(IPC.FILE_TRANSCRIBE_QUEUE_CLEAR, () => {
    fileTranscriptionManager.clearQueue()
    return fileTranscriptionManager.getQueueStatus()
  })

  ipcMain.handle(
    IPC.FILE_TRANSCRIBE_QUEUE_REORDER,
    (_event, queueIds: string[]) => {
      fileTranscriptionManager.reorderQueue(queueIds)
      return fileTranscriptionManager.getQueueStatus()
    }
  )

  // --- App ---
  ipcMain.handle(IPC.GET_APP_INFO, () => ({
    version: app.getVersion(),
    platform: process.platform
  }))
  ipcMain.handle(IPC.RESTART_APP, () => {
    app.relaunch()
    app.quit()
  })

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

    const asrMs = Date.now() - asrStart

    if (!rawText) {
      win?.webContents.send(
        IPC.TRANSCRIPTION_ERROR,
        '未辨識到語音內容。請靠近麥克風並提高音量後再試。'
      )
      emitRecordingStatus('idle')
      return
    }

    // LLM correction (fully local via Gemma 4 E4B).
    // Skip for pure non-CJK input (e.g. English) — Whisper already outputs
    // well-punctuated English, and the correction prompt is tuned for Chinese
    // so it risks translating or degrading the text.
    let correctedText = rawText
    let llmMs: number | null = null
    const hasCJK = /[\u4e00-\u9fff\u3400-\u4dbf]/.test(rawText)
    if (settings.isLLMCorrectionEnabled && hasCJK) {
      const llmStart = Date.now()
      const dictionary = store.getDictionary()
      correctedText = await correctTranscriptionLocal(rawText, settings, dictionary)
      llmMs = Date.now() - llmStart
    }

    const timing: StageTiming = {
      asrMs,
      llmMs,
      totalMs: asrMs + (llmMs ?? 0)
    }

    // Save history with audio
    const llmModelUsed = settings.isLLMCorrectionEnabled ? LOCAL_LLM_MODEL_ID : null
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

// --- File transcription export helpers ---

function buildExportFileName(sourceFileName: string, format: 'txt' | 'srt' | 'md'): string {
  const stem = sourceFileName.replace(new RegExp(`${extname(sourceFileName)}$`), '')
  return `${stem}.${format}`
}

function renderExportContent(record: FileTranscriptionRecord, format: 'txt' | 'srt' | 'md'): string {
  if (format === 'srt') return renderSrt(record)
  if (format === 'md') return renderMarkdown(record)
  return renderPlainText(record)
}

function renderPlainText(record: FileTranscriptionRecord): string {
  return record.paragraphs.map(p => p.text).join('\n\n').trim() + '\n'
}

function renderMarkdown(record: FileTranscriptionRecord): string {
  const header = `# ${record.sourceFileName}\n\n`
  const meta = `> ${formatClock(record.durationSeconds * 1000)}　·　${new Date(record.createdAt).toLocaleString('zh-TW')}\n\n`
  const body = record.paragraphs
    .map(p => `**[${formatClock(p.startMs)}]**\n\n${p.text}`)
    .join('\n\n')
  return header + meta + body + '\n'
}

function renderSrt(record: FileTranscriptionRecord): string {
  const segments = record.segments.length > 0 ? record.segments : record.paragraphs
  return segments
    .map((seg, i) => `${i + 1}\n${formatSrtTime(seg.startMs)} --> ${formatSrtTime(seg.endMs)}\n${seg.text}\n`)
    .join('\n')
}

function formatClock(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(totalSec / 3600)
  const m = Math.floor((totalSec % 3600) / 60)
  const s = totalSec % 60
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

function formatSrtTime(ms: number): string {
  const totalMs = Math.max(0, Math.floor(ms))
  const h = Math.floor(totalMs / 3600000)
  const m = Math.floor((totalMs % 3600000) / 60000)
  const s = Math.floor((totalMs % 60000) / 1000)
  const msPart = totalMs % 1000
  return `${pad(h, 2)}:${pad(m, 2)}:${pad(s, 2)},${pad(msPart, 3)}`
}

function pad(n: number, width: number): string {
  return String(n).padStart(width, '0')
}
