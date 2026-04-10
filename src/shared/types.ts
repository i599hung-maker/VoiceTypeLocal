// src/shared/types.ts

export type WhisperModelName = 'base' | 'small' | 'medium' | 'large-v3-turbo'
export type WhisperComputeType = 'cpu' | 'cuda'
export type AsrBackend = 'local' | 'openai' | 'gemini'
export type WhisperServerIdleTimeoutMinutes = 15 | 30 | 60 | 120 | 180

export type LLMModel = 'gemini-2.0-flash-lite' | 'gemini-2.0-flash' | 'gemini-2.5-flash' | 'gemma-4-31b-it' | 'gemma-4-26b-a4b-it'

export const LLM_MODEL_OPTIONS: { value: LLMModel; label: string; description: string }[] = [
  { value: 'gemini-2.0-flash-lite', label: 'Gemini 2.0 Flash Lite', description: '最快最便宜' },
  { value: 'gemini-2.0-flash', label: 'Gemini 2.0 Flash', description: '性價比最佳' },
  { value: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', description: '最強但較貴' },
  { value: 'gemma-4-31b-it', label: 'Gemma 4 31B', description: '開源大模型' },
  { value: 'gemma-4-26b-a4b-it', label: 'Gemma 4 26B MoE', description: '開源中型' },
]

export interface GeminiApiProfile {
  id: string
  name: string
  apiKey: string
}

export interface CustomPromptPreset {
  id: string
  name: string
  prompt: string
}

export interface AppSettingsData {
  // Gemini LLM
  geminiApiKey: string
  llmModel: LLMModel
  geminiApiProfiles: GeminiApiProfile[]
  activeGeminiProfileId: string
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

  // ASR
  asrBackend: AsrBackend
  whisperModel: WhisperModelName
  whisperComputeType: WhisperComputeType
  customModelFolder: string // empty string = use default
  openaiApiKey: string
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
  geminiApiKey: '',
  llmModel: 'gemini-2.0-flash-lite',
  geminiApiProfiles: [],
  activeGeminiProfileId: '',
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
  asrBackend: 'local',
  whisperModel: 'small',
  whisperComputeType: 'cpu',
  customModelFolder: '',
  openaiApiKey: '',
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

  // Model
  MODEL_STATUS: 'model:status',
  MODEL_DOWNLOAD: 'model:download',
  MODEL_DELETE: 'model:delete',
  MODEL_PROGRESS: 'model:progress',

  // API test
  TEST_GEMINI: 'api:test-gemini',
  TEST_OPENAI: 'api:test-openai',

  // App
  GET_APP_INFO: 'app:info',

  // Overlay interaction
  OVERLAY_MOUSE_ENTER: 'overlay:mouse-enter',
  OVERLAY_MOUSE_LEAVE: 'overlay:mouse-leave'
} as const
