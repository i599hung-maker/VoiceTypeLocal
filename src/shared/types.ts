// src/shared/types.ts

export type WhisperModelName = 'base' | 'small' | 'medium' | 'large-v3-turbo'
export type WhisperComputeType = 'cpu' | 'cuda'
export type WhisperServerIdleTimeoutMinutes = 15 | 30 | 60 | 120 | 180

export const LOCAL_LLM_MODEL_ID = 'gemma-4-E4B-it-Q8_0'
export const LOCAL_LLM_MODEL_LABEL = 'Gemma 4 E4B (Q8_0)'

export interface CustomPromptPreset {
  id: string
  name: string
  prompt: string
}

export interface AppSettingsData {
  // LLM correction (fully local via Gemma 4 E4B)
  isLLMCorrectionEnabled: boolean
  autoPunctuation: boolean
  removeFillerWords: boolean
  autoCorrectSelf: boolean
  autoFormatting: boolean
  writingStyle: 'casual' | 'formal' | 'professional'
  isCustomPromptMode: boolean
  customPrompt: string
  customPromptPresets: CustomPromptPreset[]
  activeCustomPromptPresetId: string

  // ASR (local Whisper only)
  whisperModel: WhisperModelName
  whisperComputeType: WhisperComputeType
  customModelFolder: string // empty string = use default
  useWhisperServer: boolean
  whisperServerAutoStandby: boolean
  whisperServerIdleTimeoutMinutes: WhisperServerIdleTimeoutMinutes

  // Hotkey (Electron accelerator format, e.g. "Ctrl+/")
  triggerHotkey: string

  // General
  showStatusOverlay: boolean
  launchAtLogin: boolean
}

export const DEFAULT_SETTINGS: AppSettingsData = {
  isLLMCorrectionEnabled: true,
  autoPunctuation: true,
  removeFillerWords: true,
  autoCorrectSelf: true,
  autoFormatting: false,
  writingStyle: 'casual',
  isCustomPromptMode: false,
  customPrompt: '',
  customPromptPresets: [],
  activeCustomPromptPresetId: '',
  whisperModel: 'small',
  whisperComputeType: 'cpu',
  customModelFolder: '',
  useWhisperServer: true,
  whisperServerAutoStandby: true,
  whisperServerIdleTimeoutMinutes: 30,
  triggerHotkey: 'Ctrl+/',
  showStatusOverlay: true,
  launchAtLogin: false
}

export interface DictionaryEntry {
  id: string // UUID
  term: string
  pronunciation: string
  note: string
}

export interface StageTiming {
  asrMs: number
  llmMs: number | null // null when LLM correction is disabled
  totalMs: number
}

export interface TranscriptionRecord {
  id: string // UUID
  rawText: string
  correctedText: string
  timestamp: string // ISO 8601
  durationSeconds: number
  audioFileName: string | null
  whisperModel: string
  llmModel?: string | null
  timing?: StageTiming
}

export interface WhisperModelStatusItem {
  name: WhisperModelName
  downloaded: boolean
  fileName: string
  bytes: number | null
}

export interface WhisperModelStatus {
  selectedModel: WhisperModelName
  selectedModelDownloaded: boolean
  modelDirectory: string
  models: WhisperModelStatusItem[]
}

export interface WhisperModelProgress {
  model: WhisperModelName
  progress: number
}

export type LocalLLMStatusState =
  | 'not-downloaded'
  | 'downloading'
  | 'ready'
  | 'loading'
  | 'error'

export interface LocalLLMStatus {
  state: LocalLLMStatusState
  progress?: number // 0-100 when downloading
  bytesDownloaded?: number
  bytesTotal?: number
  modelPath: string
  error?: string
}

// IPC channel names
export const IPC = {
  // Settings
  GET_SETTINGS: 'store:get-settings',
  SET_SETTING: 'store:set-setting',

  // Dictionary
  GET_DICTIONARY: 'dict:get-all',
  ADD_DICT_ENTRY: 'dict:add',
  UPDATE_DICT_ENTRY: 'dict:update',
  DELETE_DICT_ENTRY: 'dict:delete',

  // History
  GET_HISTORY: 'history:get-all',
  DELETE_HISTORY: 'history:delete',
  CLEAR_HISTORY: 'history:clear-all',
  GET_AUDIO_DATA: 'history:get-audio-data',

  // Recording
  START_RECORDING: 'recording:start',
  STOP_RECORDING: 'recording:stop',
  CANCEL_RECORDING: 'recording:cancel',
  RECORDING_STATUS: 'recording:status',
  AUDIO_LEVEL: 'recording:audio-level',

  // Transcription events (main → renderer)
  TRANSCRIPTION_STARTED: 'transcription:started',
  TRANSCRIPTION_RESULT: 'transcription:result',
  TRANSCRIPTION_ERROR: 'transcription:error',

  // Whisper model
  MODEL_STATUS: 'model:status',
  MODEL_DOWNLOAD: 'model:download',
  MODEL_DELETE: 'model:delete',
  MODEL_PROGRESS: 'model:progress',

  // Local LLM (Gemma 4 E4B)
  LOCAL_LLM_STATUS: 'local-llm:status',
  LOCAL_LLM_DOWNLOAD: 'local-llm:download',
  LOCAL_LLM_CANCEL_DOWNLOAD: 'local-llm:cancel-download',
  LOCAL_LLM_DELETE: 'local-llm:delete',
  LOCAL_LLM_PROGRESS: 'local-llm:progress',

  // App
  GET_APP_INFO: 'app:info',

  // Overlay interaction
  OVERLAY_MOUSE_ENTER: 'overlay:mouse-enter',
  OVERLAY_MOUSE_LEAVE: 'overlay:mouse-leave'
} as const
