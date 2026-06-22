// src/shared/types.ts

export type WhisperModelName = 'base' | 'small' | 'medium' | 'large-v3-turbo'
export type WhisperComputeType = 'cpu' | 'cuda'
export type WhisperServerIdleTimeoutMinutes = 15 | 30 | 60 | 120 | 180

export type AlignmentStatus = 'aligned' | 'partial' | 'fallback'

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

export type TranscriptionKind = 'push-to-talk' | 'live'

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
  /**
   * Origin of the recording. Undefined on records created before this field
   * was added — treat as 'push-to-talk'.
   */
  kind?: TranscriptionKind
}

// --- Live transcription (continuous mic streaming → near-real-time text) ---

export interface LiveTranscriptSegment {
  /** Stable id assigned when the segment is first emitted. */
  id: string
  /** Seconds since session start when this window's audio began. */
  startSec: number
  /** Seconds since session start when this window's audio ended. */
  endSec: number
  text: string
}

export interface LiveTranscriptUpdate {
  segments: LiveTranscriptSegment[]
  durationSec: number
  isFinal: boolean
  /** Final-only: corrected text after the optional end-of-session LLM pass. */
  correctedText?: string
  /**
   * Final-only: did Gemma actually run? May be false even when the user
   * picked "Gemma 修正後存" if the language gate decided LLM was a bad fit
   * (e.g. live mode set to 'auto' but the captured audio was English).
   */
  llmApplied?: boolean
  /** Final-only: did the user ask for LLM correction at stop time? */
  llmRequested?: boolean
  /** Final-only: history record id (if persisted). */
  recordId?: string
}

export type LiveTranscribeStatus =
  | 'idle'
  | 'preparing'
  | 'recording'
  | 'finalizing'
  | 'error'

/**
 * Language hint for live-mode whisper.
 *   - 'auto': let whisper-cpp auto-detect each window
 *   - 'zh' / 'en': force a specific language (avoids the "speaks English →
 *     gets Chinese hallucinations" failure mode of locking server to zh)
 *
 * Push-to-talk and file transcription continue to use whatever language the
 * server was configured with; this option is live-mode-only by design.
 */
export type LiveTranscribeLanguage = 'auto' | 'zh' | 'en'

export interface LiveTranscribeStartOptions {
  /** Window length in seconds (also the cadence at which text appears). */
  windowSeconds?: number
  /** Source-language hint passed to whisper. Defaults to 'auto'. */
  language?: LiveTranscribeLanguage
}

export interface LiveTranscribeStopOptions {
  /** Run Gemma over the full transcript before saving to history. */
  runLLM: boolean
}

// --- File transcription (upload audio/video → long transcript) ---

export type FileTranscribeOutputFormat = 'segment' | 'timestamped' | 'paragraph'

export interface TranscriptSegment {
  startMs: number
  endMs: number
  text: string
}

export interface TranscriptParagraph {
  startMs: number
  endMs: number
  text: string
}

/**
 * Audio enhancement controls. Two pipeline stages can be toggled
 * independently:
 *   - DeepFilterNet denoise (with strength selector)
 *   - ffmpeg loudnorm (binary on/off)
 * Both off = raw decoded WAV goes straight to ASR.
 */
export type EnhanceStrength = 'subtle' | 'weak' | 'medium' | 'strong'

export interface EnhanceOptions {
  denoise: boolean
  /** Ignored when denoise === false. */
  denoiseStrength: EnhanceStrength
  loudnorm: boolean
}

export interface FileTranscribeOptions {
  outputFormat: FileTranscribeOutputFormat
  useLLMCorrection: boolean
  enhance: EnhanceOptions
}

export interface FileTranscriptionRecord {
  id: string
  sourceFileName: string
  sourceFileSizeBytes: number
  durationSeconds: number
  rawText: string
  segments: TranscriptSegment[]
  paragraphs: TranscriptParagraph[]
  outputFormat: FileTranscribeOutputFormat
  whisperModel: string
  llmCorrected: boolean
  llmModel: string | null
  audioFileName: string | null // extracted 16kHz WAV; null if save failed
  createdAt: string // ISO 8601
  timing: {
    decodeMs: number
    enhanceMs: number | null
    asrMs: number
    llmMs: number | null
    totalMs: number
  }
  alignmentStatus?: AlignmentStatus  // undefined for records created before this feature
  /**
   * Audio enhancement actually applied to this transcription. Undefined for:
   *   - legacy records created before this field was added
   *   - jobs where the user disabled both stages (no enhancement attempted)
   *   - jobs where enhancement was attempted but soft-fell-back to the
   *     original decoded WAV (i.e. enhanceMs is also null)
   */
  enhance?: EnhanceOptions
}

export type FileTranscribeStage =
  | 'preparing'
  | 'decoding'
  | 'enhancing'
  | 'transcribing'
  | 'correcting'
  | 'finalizing'
  | 'done'
  | 'error'
  | 'cancelled'

export interface FileTranscribeProgress {
  jobId: string
  stage: FileTranscribeStage
  // 0..1 overall progress
  progress: number
  // Milliseconds of audio already processed (transcribing stage only)
  processedAudioMs?: number
  totalAudioMs?: number
  chunkIndex?: number
  totalChunks?: number
  elapsedMs: number
  etaMs?: number
  message?: string
  error?: string
  record?: FileTranscriptionRecord
}

export interface FileTranscribeStartResult {
  jobId: string
}

export interface FileTranscribeActiveJob {
  jobId: string
  fileName: string
  lastProgress: FileTranscribeProgress
}

export interface FileTranscribePickResult {
  path: string
  fileName: string
  sizeBytes: number
}

// --- Multi-file queue types ---

export type QueuedFileStatus = 'pending' | 'active' | 'done' | 'error' | 'cancelled'

export interface QueuedFileItem {
  queueId: string    // UUID for queue management
  path: string
  fileName: string
  sizeBytes: number
  status: QueuedFileStatus
  jobId?: string     // populated once the job starts
  error?: string
  addedAt: string    // ISO 8601
}

export interface FileTranscribeQueueStatus {
  items: QueuedFileItem[]
  isProcessing: boolean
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

export interface AlignmentModelStatus {
  state: 'not-downloaded' | 'downloading' | 'ready' | 'error'
  progress?: number       // 0-100, only when downloading
  bytesDownloaded?: number
  totalBytes?: number
  error?: string
}

export interface ComputeRuntimeStatus {
  active: boolean
  effectiveComputeType: WhisperComputeType | null
  binaryPath: string | null
}

export interface WhisperComputeDiagnostics {
  requestedComputeType: WhisperComputeType
  mainBinaryPath: string
  mainBinaryVariant: 'cpu' | 'cuda' | 'legacy'
  mainEffectiveComputeType: WhisperComputeType
  serverBinaryPath: string
  serverBinaryVariant: 'cpu' | 'cuda' | 'legacy'
  serverEffectiveComputeType: WhisperComputeType
  runtime: ComputeRuntimeStatus
}

export interface LocalLlmComputeDiagnostics {
  requestedComputeType: WhisperComputeType
  gpuLayers: 'max' | 0
  modelDownloaded: boolean
  modelPath: string
  lastBuildGpu: string | null
  lastBuildPath: string | null
  buildMatchesRequested: boolean
  runtime: {
    loaded: boolean
    effectiveComputeType: WhisperComputeType | null
  }
}

export interface ComputeDiagnostics {
  platform: string
  requestedComputeType: WhisperComputeType
  nvidiaDriverPresent: boolean
  cudaLikelyActive: boolean
  needsReload: boolean
  summary: string
  whisper: WhisperComputeDiagnostics
  localLlm: LocalLlmComputeDiagnostics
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

  // Live transcription (continuous mic → near-real-time text)
  START_LIVE_TRANSCRIBE: 'live:start',
  STOP_LIVE_TRANSCRIBE: 'live:stop',
  CANCEL_LIVE_TRANSCRIBE: 'live:cancel',
  LIVE_TRANSCRIBE_STATUS: 'live:status',
  LIVE_TRANSCRIPT_UPDATE: 'live:transcript-update',
  LIVE_TRANSCRIBE_ERROR: 'live:error',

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
  COMPUTE_DIAGNOSTICS: 'compute:diagnostics',

  // Alignment model
  ALIGNMENT_MODEL_STATUS: 'alignment-model:status',
  ALIGNMENT_MODEL_DOWNLOAD: 'alignment-model:download',
  ALIGNMENT_MODEL_CANCEL_DOWNLOAD: 'alignment-model:cancel-download',
  ALIGNMENT_MODEL_DELETE: 'alignment-model:delete',
  ALIGNMENT_MODEL_PROGRESS: 'alignment-model:progress',

  // File transcription (upload audio/video)
  FILE_TRANSCRIBE_PICK: 'file-transcribe:pick',
  FILE_TRANSCRIBE_PICK_MULTI: 'file-transcribe:pick-multi',
  FILE_TRANSCRIBE_START: 'file-transcribe:start',
  FILE_TRANSCRIBE_CANCEL: 'file-transcribe:cancel',
  FILE_TRANSCRIBE_ACTIVE: 'file-transcribe:active',
  FILE_TRANSCRIBE_PROGRESS: 'file-transcribe:progress',
  FILE_TRANSCRIBE_APPLY_LLM: 'file-transcribe:apply-llm',
  FILE_TRANSCRIBE_GET_AUDIO: 'file-transcribe:get-audio',
  FILE_TRANSCRIBE_LIST: 'file-transcribe:list',
  FILE_TRANSCRIBE_GET: 'file-transcribe:get',
  FILE_TRANSCRIBE_DELETE: 'file-transcribe:delete',
  FILE_TRANSCRIBE_CLEAR: 'file-transcribe:clear',
  FILE_TRANSCRIBE_EXPORT: 'file-transcribe:export',
  FILE_TRANSCRIBE_EXPORT_BATCH: 'file-transcribe:export-batch',
  // Multi-file queue
  FILE_TRANSCRIBE_ENQUEUE_MULTI: 'file-transcribe:enqueue-multi',
  FILE_TRANSCRIBE_QUEUE_STATUS: 'file-transcribe:queue-status',
  FILE_TRANSCRIBE_QUEUE_REMOVE: 'file-transcribe:queue-remove',
  FILE_TRANSCRIBE_QUEUE_CLEAR: 'file-transcribe:queue-clear',
  FILE_TRANSCRIBE_QUEUE_REORDER: 'file-transcribe:queue-reorder',
  FILE_TRANSCRIBE_QUEUE_CHANGED: 'file-transcribe:queue-changed',

  // App
  GET_APP_INFO: 'app:info',
  RESTART_APP: 'app:restart',

  // Overlay interaction
  OVERLAY_MOUSE_ENTER: 'overlay:mouse-enter',
  OVERLAY_MOUSE_LEAVE: 'overlay:mouse-leave'
} as const
