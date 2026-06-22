import { contextBridge, ipcRenderer } from 'electron'
import { IPC } from '../shared/types'
import type {
  FileTranscribeActiveJob,
  FileTranscribeOptions,
  FileTranscribePickResult,
  FileTranscribeProgress,
  FileTranscribeQueueStatus,
  FileTranscribeStartResult,
  FileTranscribeOutputFormat,
  FileTranscriptionRecord,
  LiveTranscribeStartOptions,
  LiveTranscribeStatus,
  LiveTranscribeStopOptions,
  LiveTranscriptUpdate,
  QueuedFileItem,
  ComputeDiagnostics,
  WhisperModelName,
  WhisperModelProgress,
  WhisperModelStatus,
  LocalLLMStatus,
  AlignmentModelStatus
} from '../shared/types'

const api = {
  platform: process.platform,

  // Settings
  getSettings: () => ipcRenderer.invoke(IPC.GET_SETTINGS),
  setSetting: (key: string, value: unknown) => ipcRenderer.invoke(IPC.SET_SETTING, key, value),

  // Dictionary
  getDictionary: () => ipcRenderer.invoke(IPC.GET_DICTIONARY),
  addDictEntry: (term: string, pronunciation: string, note: string) =>
    ipcRenderer.invoke(IPC.ADD_DICT_ENTRY, term, pronunciation, note),
  updateDictEntry: (entry: unknown) => ipcRenderer.invoke(IPC.UPDATE_DICT_ENTRY, entry),
  deleteDictEntry: (id: string) => ipcRenderer.invoke(IPC.DELETE_DICT_ENTRY, id),

  // History
  getHistory: () => ipcRenderer.invoke(IPC.GET_HISTORY),
  deleteHistory: (id: string) => ipcRenderer.invoke(IPC.DELETE_HISTORY, id),
  clearHistory: () => ipcRenderer.invoke(IPC.CLEAR_HISTORY),
  getAudioData: (audioFileName: string): Promise<ArrayBuffer> => ipcRenderer.invoke(IPC.GET_AUDIO_DATA, audioFileName),

  // Recording
  startRecording: () => ipcRenderer.invoke(IPC.START_RECORDING),
  stopRecording: () => ipcRenderer.invoke(IPC.STOP_RECORDING),
  cancelRecording: () => ipcRenderer.invoke(IPC.CANCEL_RECORDING),

  // Live transcription (continuous mic → near-real-time text)
  startLiveTranscribe: (options?: LiveTranscribeStartOptions): Promise<{ ok?: true; error?: string }> =>
    ipcRenderer.invoke(IPC.START_LIVE_TRANSCRIBE, options ?? {}),
  stopLiveTranscribe: (options: LiveTranscribeStopOptions): Promise<{ ok?: true; error?: string; recordId?: string }> =>
    ipcRenderer.invoke(IPC.STOP_LIVE_TRANSCRIBE, options),
  cancelLiveTranscribe: (): Promise<{ ok?: true; error?: string }> =>
    ipcRenderer.invoke(IPC.CANCEL_LIVE_TRANSCRIBE),
  onLiveTranscribeStatus: (callback: (status: LiveTranscribeStatus) => void) => {
    const listener = (_event: unknown, status: LiveTranscribeStatus) => callback(status)
    ipcRenderer.on(IPC.LIVE_TRANSCRIBE_STATUS, listener)
    return () => ipcRenderer.removeListener(IPC.LIVE_TRANSCRIBE_STATUS, listener)
  },
  onLiveTranscriptUpdate: (callback: (update: LiveTranscriptUpdate) => void) => {
    const listener = (_event: unknown, update: LiveTranscriptUpdate) => callback(update)
    ipcRenderer.on(IPC.LIVE_TRANSCRIPT_UPDATE, listener)
    return () => ipcRenderer.removeListener(IPC.LIVE_TRANSCRIPT_UPDATE, listener)
  },
  onLiveTranscribeError: (callback: (error: string) => void) => {
    const listener = (_event: unknown, error: string) => callback(error)
    ipcRenderer.on(IPC.LIVE_TRANSCRIBE_ERROR, listener)
    return () => ipcRenderer.removeListener(IPC.LIVE_TRANSCRIBE_ERROR, listener)
  },

  // Whisper model
  getModelStatus: (): Promise<WhisperModelStatus> => ipcRenderer.invoke(IPC.MODEL_STATUS),
  downloadModel: (model: WhisperModelName): Promise<WhisperModelStatus> => ipcRenderer.invoke(IPC.MODEL_DOWNLOAD, model),
  deleteModel: (model: WhisperModelName): Promise<WhisperModelStatus> => ipcRenderer.invoke(IPC.MODEL_DELETE, model),

  // Local LLM (Gemma 4 E4B)
  getLocalLLMStatus: (): Promise<LocalLLMStatus> => ipcRenderer.invoke(IPC.LOCAL_LLM_STATUS),
  downloadLocalLLM: (): Promise<LocalLLMStatus> => ipcRenderer.invoke(IPC.LOCAL_LLM_DOWNLOAD),
  cancelLocalLLMDownload: (): Promise<LocalLLMStatus> => ipcRenderer.invoke(IPC.LOCAL_LLM_CANCEL_DOWNLOAD),
  deleteLocalLLM: (): Promise<LocalLLMStatus> => ipcRenderer.invoke(IPC.LOCAL_LLM_DELETE),
  getComputeDiagnostics: (): Promise<ComputeDiagnostics> => ipcRenderer.invoke(IPC.COMPUTE_DIAGNOSTICS),

  // Alignment model (wav2vec2-CTC for forced alignment)
  getAlignmentModelStatus: (): Promise<AlignmentModelStatus> => ipcRenderer.invoke(IPC.ALIGNMENT_MODEL_STATUS),
  downloadAlignmentModel: (): Promise<AlignmentModelStatus> => ipcRenderer.invoke(IPC.ALIGNMENT_MODEL_DOWNLOAD),
  cancelAlignmentModelDownload: (): Promise<AlignmentModelStatus> => ipcRenderer.invoke(IPC.ALIGNMENT_MODEL_CANCEL_DOWNLOAD),
  deleteAlignmentModel: (): Promise<AlignmentModelStatus> => ipcRenderer.invoke(IPC.ALIGNMENT_MODEL_DELETE),

  // File transcription
  pickFileToTranscribe: (): Promise<FileTranscribePickResult | null> =>
    ipcRenderer.invoke(IPC.FILE_TRANSCRIBE_PICK),
  startFileTranscription: (
    inputPath: string,
    options: FileTranscribeOptions
  ): Promise<FileTranscribeStartResult> =>
    ipcRenderer.invoke(IPC.FILE_TRANSCRIBE_START, inputPath, options),
  cancelFileTranscription: (jobId?: string): Promise<{ cancelled: boolean }> =>
    ipcRenderer.invoke(IPC.FILE_TRANSCRIBE_CANCEL, jobId),
  getActiveFileTranscribeJob: (): Promise<FileTranscribeActiveJob | null> =>
    ipcRenderer.invoke(IPC.FILE_TRANSCRIBE_ACTIVE),
  applyLLMCorrection: (recordId: string): Promise<FileTranscribeStartResult> =>
    ipcRenderer.invoke(IPC.FILE_TRANSCRIBE_APPLY_LLM, recordId),
  getFileTranscriptionAudio: (audioFileName: string): Promise<ArrayBuffer> =>
    ipcRenderer.invoke(IPC.FILE_TRANSCRIBE_GET_AUDIO, audioFileName),
  listFileTranscriptions: (): Promise<FileTranscriptionRecord[]> =>
    ipcRenderer.invoke(IPC.FILE_TRANSCRIBE_LIST),
  getFileTranscription: (id: string): Promise<FileTranscriptionRecord | null> =>
    ipcRenderer.invoke(IPC.FILE_TRANSCRIBE_GET, id),
  deleteFileTranscription: (id: string): Promise<FileTranscriptionRecord[]> =>
    ipcRenderer.invoke(IPC.FILE_TRANSCRIBE_DELETE, id),
  clearFileTranscriptions: (): Promise<FileTranscriptionRecord[]> =>
    ipcRenderer.invoke(IPC.FILE_TRANSCRIBE_CLEAR),
  exportFileTranscription: (
    record: FileTranscriptionRecord,
    format: 'txt' | 'srt' | 'md',
    mode: FileTranscribeOutputFormat
  ): Promise<{ path: string } | null> =>
    ipcRenderer.invoke(IPC.FILE_TRANSCRIBE_EXPORT, record, format, mode),
  exportFileTranscriptionsBatch: (
    records: FileTranscriptionRecord[],
    format: 'txt' | 'srt' | 'md',
    mode: FileTranscribeOutputFormat
  ): Promise<{ dir: string; total: number; written: number; failed: number } | null> =>
    ipcRenderer.invoke(IPC.FILE_TRANSCRIBE_EXPORT_BATCH, records, format, mode),
  onFileTranscribeProgress: (callback: (progress: FileTranscribeProgress) => void) => {
    const listener = (_event: unknown, progress: FileTranscribeProgress) => callback(progress)
    ipcRenderer.on(IPC.FILE_TRANSCRIBE_PROGRESS, listener)
    return () => ipcRenderer.removeListener(IPC.FILE_TRANSCRIBE_PROGRESS, listener)
  },

  // Multi-file queue
  pickMultipleFiles: (): Promise<FileTranscribePickResult[]> =>
    ipcRenderer.invoke(IPC.FILE_TRANSCRIBE_PICK_MULTI),
  enqueueMultiFileTranscription: (
    files: Array<{ path: string; fileName: string; sizeBytes: number }>,
    options: FileTranscribeOptions
  ): Promise<{ items: QueuedFileItem[] }> =>
    ipcRenderer.invoke(IPC.FILE_TRANSCRIBE_ENQUEUE_MULTI, files, options),
  getFileTranscribeQueueStatus: (): Promise<FileTranscribeQueueStatus> =>
    ipcRenderer.invoke(IPC.FILE_TRANSCRIBE_QUEUE_STATUS),
  removeFromFileTranscribeQueue: (queueId: string): Promise<{ removed: boolean }> =>
    ipcRenderer.invoke(IPC.FILE_TRANSCRIBE_QUEUE_REMOVE, queueId),
  clearFileTranscribeQueue: (): Promise<FileTranscribeQueueStatus> =>
    ipcRenderer.invoke(IPC.FILE_TRANSCRIBE_QUEUE_CLEAR),
  reorderFileTranscribeQueue: (queueIds: string[]): Promise<FileTranscribeQueueStatus> =>
    ipcRenderer.invoke(IPC.FILE_TRANSCRIBE_QUEUE_REORDER, queueIds),
  onFileTranscribeQueueChanged: (callback: (status: FileTranscribeQueueStatus) => void) => {
    const listener = (_event: unknown, status: FileTranscribeQueueStatus) => callback(status)
    ipcRenderer.on(IPC.FILE_TRANSCRIBE_QUEUE_CHANGED, listener)
    return () => ipcRenderer.removeListener(IPC.FILE_TRANSCRIBE_QUEUE_CHANGED, listener)
  },

  // App
  getAppInfo: () => ipcRenderer.invoke(IPC.GET_APP_INFO),
  restartApp: (): Promise<void> => ipcRenderer.invoke(IPC.RESTART_APP),

  // Overlay interaction
  overlayMouseEnter: () => ipcRenderer.send(IPC.OVERLAY_MOUSE_ENTER),
  overlayMouseLeave: () => ipcRenderer.send(IPC.OVERLAY_MOUSE_LEAVE),

  // Events from main process
  onTranscriptionResult: (callback: (result: unknown) => void) => {
    const listener = (_event: unknown, result: unknown) => callback(result)
    ipcRenderer.on(IPC.TRANSCRIPTION_RESULT, listener)
    return () => ipcRenderer.removeListener(IPC.TRANSCRIPTION_RESULT, listener)
  },
  onTranscriptionError: (callback: (error: string) => void) => {
    const listener = (_event: unknown, error: string) => callback(error)
    ipcRenderer.on(IPC.TRANSCRIPTION_ERROR, listener)
    return () => ipcRenderer.removeListener(IPC.TRANSCRIPTION_ERROR, listener)
  },
  onRecordingStatus: (callback: (status: string) => void) => {
    const listener = (_event: unknown, status: string) => callback(status)
    ipcRenderer.on(IPC.RECORDING_STATUS, listener)
    return () => ipcRenderer.removeListener(IPC.RECORDING_STATUS, listener)
  },
  onModelProgress: (callback: (progress: WhisperModelProgress) => void) => {
    const listener = (_event: unknown, progress: WhisperModelProgress) => callback(progress)
    ipcRenderer.on(IPC.MODEL_PROGRESS, listener)
    return () => ipcRenderer.removeListener(IPC.MODEL_PROGRESS, listener)
  },
  onLocalLLMProgress: (callback: (status: LocalLLMStatus) => void) => {
    const listener = (_event: unknown, status: LocalLLMStatus) => callback(status)
    ipcRenderer.on(IPC.LOCAL_LLM_PROGRESS, listener)
    return () => ipcRenderer.removeListener(IPC.LOCAL_LLM_PROGRESS, listener)
  },
  onAlignmentModelProgress: (callback: (status: AlignmentModelStatus) => void) => {
    const listener = (_event: unknown, status: AlignmentModelStatus) => callback(status)
    ipcRenderer.on(IPC.ALIGNMENT_MODEL_PROGRESS, listener)
    return () => ipcRenderer.removeListener(IPC.ALIGNMENT_MODEL_PROGRESS, listener)
  },
  onAudioLevel: (callback: (level: number) => void) => {
    const listener = (_event: unknown, level: number) => callback(level)
    ipcRenderer.on(IPC.AUDIO_LEVEL, listener)
    return () => ipcRenderer.removeListener(IPC.AUDIO_LEVEL, listener)
  }
}

contextBridge.exposeInMainWorld('api', api)

export type ElectronAPI = typeof api
