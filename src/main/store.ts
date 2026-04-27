import Store from 'electron-store'
import { app } from 'electron'
import { join } from 'path'
import { existsSync, mkdirSync, unlinkSync } from 'fs'
import { writeFile, readFile, copyFile } from 'fs/promises'
import { randomUUID } from 'crypto'
import type {
  AppSettingsData,
  DictionaryEntry,
  FileTranscriptionRecord,
  TranscriptionKind,
  TranscriptionRecord,
  StageTiming
} from '../shared/types'
import { DEFAULT_SETTINGS } from '../shared/types'

interface StoreSchema {
  settings: AppSettingsData
  dictionary: DictionaryEntry[]
  history: TranscriptionRecord[]
  fileTranscriptions: FileTranscriptionRecord[]
}

const FILE_TRANSCRIPTION_LIMIT = 50

export class StoreManager {
  private store: Store<StoreSchema>

  constructor(opts?: { isTest?: boolean }) {
    this.store = new Store<StoreSchema>({
      name: opts?.isTest ? `voicetypepro-test-${Date.now()}` : 'voicetypepro',
      defaults: {
        settings: { ...DEFAULT_SETTINGS },
        dictionary: [],
        history: [],
        fileTranscriptions: []
      },
      ...(opts?.isTest ? { cwd: '/tmp' } : {})
    })
  }

  // --- Audio directory ---

  getAudioDir(): string {
    const dir = join(app.getPath('userData'), 'audio')
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    return dir
  }

  getAudioFilePath(audioFileName: string): string {
    return join(this.getAudioDir(), audioFileName)
  }

  async readAudioFile(audioFileName: string): Promise<Buffer> {
    return readFile(this.getAudioFilePath(audioFileName))
  }

  private deleteAudioFile(audioFileName: string | null | undefined): void {
    if (!audioFileName) return
    try {
      const filePath = join(this.getAudioDir(), audioFileName)
      if (existsSync(filePath)) unlinkSync(filePath)
    } catch { /* ignore cleanup errors */ }
  }

  // --- Settings ---

  getSettings(): AppSettingsData {
    const raw = (this.store.get('settings') ?? {}) as Record<string, unknown>

    // Keep only fields that still exist in AppSettingsData (drops legacy
    // cloud fields such as geminiApiKey / openaiApiKey / llmModel / asrBackend
    // / geminiApiProfiles / activeGeminiProfileId from older installs).
    const cleaned: Partial<AppSettingsData> = {}
    for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof AppSettingsData)[]) {
      if (key in raw) {
        ;(cleaned as Record<string, unknown>)[key] = raw[key]
      }
    }

    const merged: AppSettingsData = { ...DEFAULT_SETTINGS, ...cleaned }

    // Migrate old single customPrompt to presets array
    if (merged.customPrompt && merged.customPromptPresets.length === 0) {
      const preset = {
        id: randomUUID(),
        name: '自訂 Prompt 1',
        prompt: merged.customPrompt,
      }
      merged.customPromptPresets = [preset]
      merged.activeCustomPromptPresetId = preset.id
      merged.customPrompt = ''
    }

    this.store.set('settings', merged)
    return merged
  }

  setSetting<K extends keyof AppSettingsData>(key: K, value: AppSettingsData[K]): void {
    this.store.set(`settings.${key}`, value)
  }

  // --- Dictionary ---

  getDictionary(): DictionaryEntry[] {
    return this.store.get('dictionary')
  }

  addDictEntry(term: string, pronunciation: string, note: string): DictionaryEntry {
    const entry: DictionaryEntry = { id: randomUUID(), term, pronunciation, note }
    const dict = this.getDictionary()
    dict.push(entry)
    this.store.set('dictionary', dict)
    return entry
  }

  updateDictEntry(updated: DictionaryEntry): void {
    const dict = this.getDictionary()
    const idx = dict.findIndex(e => e.id === updated.id)
    if (idx >= 0) {
      dict[idx] = updated
      this.store.set('dictionary', dict)
    }
  }

  deleteDictEntry(id: string): void {
    const dict = this.getDictionary().filter(e => e.id !== id)
    this.store.set('dictionary', dict)
  }

  // --- History ---

  getHistory(): TranscriptionRecord[] {
    return this.store.get('history')
  }

  async addHistory(
    rawText: string,
    correctedText: string,
    durationSeconds: number,
    wavBuffer: Buffer | null,
    whisperModel: string,
    timing?: StageTiming,
    llmModel?: string | null,
    kind?: TranscriptionKind
  ): Promise<TranscriptionRecord> {
    const id = randomUUID()
    let audioFileName: string | null = null

    if (wavBuffer) {
      audioFileName = `${id}.wav`
      await writeFile(this.getAudioFilePath(audioFileName), wavBuffer)
    }

    const record: TranscriptionRecord = {
      id,
      rawText,
      correctedText,
      timestamp: new Date().toISOString(),
      durationSeconds,
      audioFileName,
      whisperModel,
      llmModel: llmModel ?? null,
      ...(timing ? { timing } : {}),
      ...(kind ? { kind } : {})
    }

    const history = this.getHistory()
    history.unshift(record)

    // Delete audio files for records that will be truncated
    if (history.length > 200) {
      for (let i = 200; i < history.length; i++) {
        this.deleteAudioFile(history[i].audioFileName)
      }
      history.length = 200
    }

    this.store.set('history', history)
    return record
  }

  deleteHistory(id: string): void {
    const history = this.getHistory()
    const record = history.find(r => r.id === id)
    if (record) {
      this.deleteAudioFile(record.audioFileName)
    }
    this.store.set('history', history.filter(r => r.id !== id))
  }

  clearHistory(): void {
    const history = this.getHistory()
    for (const record of history) {
      this.deleteAudioFile(record.audioFileName)
    }
    this.store.set('history', [])
  }

  // --- File transcription ---

  getFileTranscriptionDir(): string {
    const dir = join(app.getPath('userData'), 'file-transcriptions')
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    return dir
  }

  private getFileTranscriptionAudioPath(audioFileName: string): string {
    return join(this.getFileTranscriptionDir(), audioFileName)
  }

  async readFileTranscriptionAudio(audioFileName: string): Promise<Buffer> {
    return readFile(this.getFileTranscriptionAudioPath(audioFileName))
  }

  /**
   * Copy the (temporary) decoded WAV into permanent storage and return the
   * stored filename. Called by the orchestrator after every successful job.
   */
  async saveFileTranscriptionAudio(jobId: string, sourceWavPath: string): Promise<string> {
    const fileName = `${jobId}.wav`
    const destination = this.getFileTranscriptionAudioPath(fileName)
    await copyFile(sourceWavPath, destination)
    return fileName
  }

  private deleteFileTranscriptionAudio(audioFileName: string | null | undefined): void {
    if (!audioFileName) return
    try {
      const filePath = this.getFileTranscriptionAudioPath(audioFileName)
      if (existsSync(filePath)) unlinkSync(filePath)
    } catch { /* ignore */ }
  }

  getFileTranscriptions(): FileTranscriptionRecord[] {
    return (this.store.get('fileTranscriptions') ?? []) as FileTranscriptionRecord[]
  }

  getFileTranscription(id: string): FileTranscriptionRecord | null {
    return this.getFileTranscriptions().find(r => r.id === id) ?? null
  }

  addFileTranscription(record: FileTranscriptionRecord): void {
    const list = this.getFileTranscriptions()
    list.unshift(record)
    if (list.length > FILE_TRANSCRIPTION_LIMIT) {
      for (let i = FILE_TRANSCRIPTION_LIMIT; i < list.length; i++) {
        this.deleteFileTranscriptionAudio(list[i].audioFileName)
      }
      list.length = FILE_TRANSCRIPTION_LIMIT
    }
    this.store.set('fileTranscriptions', list)
  }

  replaceFileTranscription(updated: FileTranscriptionRecord): void {
    const list = this.getFileTranscriptions()
    const idx = list.findIndex(r => r.id === updated.id)
    if (idx < 0) return
    list[idx] = updated
    this.store.set('fileTranscriptions', list)
  }

  deleteFileTranscription(id: string): void {
    const list = this.getFileTranscriptions()
    const record = list.find(r => r.id === id)
    if (record) this.deleteFileTranscriptionAudio(record.audioFileName)
    this.store.set('fileTranscriptions', list.filter(r => r.id !== id))
  }

  clearFileTranscriptions(): void {
    const list = this.getFileTranscriptions()
    for (const record of list) {
      this.deleteFileTranscriptionAudio(record.audioFileName)
    }
    this.store.set('fileTranscriptions', [])
  }
}
