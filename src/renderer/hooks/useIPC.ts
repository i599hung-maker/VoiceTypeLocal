import { useState, useEffect, useCallback, useRef } from 'react'
import type {
  AlignmentModelStatus,
  AppSettingsData,
  DictionaryEntry,
  FileTranscribeProgress,
  FileTranscribeQueueStatus,
  FileTranscriptionRecord,
  LiveTranscribeStartOptions,
  LiveTranscribeStatus,
  LiveTranscriptSegment,
  LiveTranscriptUpdate,
  TranscriptionRecord
} from '../../shared/types'

export function useSettings() {
  const [settings, setSettings] = useState<AppSettingsData | null>(null)

  useEffect(() => {
    window.api.getSettings().then(setSettings)
  }, [])

  const updateSetting = useCallback(async (key: string, value: unknown) => {
    await window.api.setSetting(key, value)
    setSettings(await window.api.getSettings())
  }, [])

  return { settings, updateSetting, reload: () => window.api.getSettings().then(setSettings) }
}

export function useDictionary() {
  const [entries, setEntries] = useState<DictionaryEntry[]>([])

  const reload = useCallback(async () => {
    setEntries(await window.api.getDictionary())
  }, [])

  useEffect(() => { reload() }, [reload])

  return {
    entries,
    add: async (term: string, pronunciation: string, note: string) => {
      await window.api.addDictEntry(term, pronunciation, note)
      await reload()
    },
    update: async (entry: DictionaryEntry) => {
      await window.api.updateDictEntry(entry)
      await reload()
    },
    remove: async (id: string) => {
      await window.api.deleteDictEntry(id)
      await reload()
    }
  }
}

export function useHistory() {
  const [records, setRecords] = useState<TranscriptionRecord[]>([])

  const reload = useCallback(async () => {
    setRecords(await window.api.getHistory())
  }, [])

  useEffect(() => { reload() }, [reload])

  return {
    records,
    reload,
    remove: async (id: string) => {
      await window.api.deleteHistory(id)
      await reload()
    },
    clearAll: async () => {
      await window.api.clearHistory()
      await reload()
    }
  }
}

export function useFileTranscriptions() {
  const [records, setRecords] = useState<FileTranscriptionRecord[]>([])

  const reload = useCallback(async () => {
    setRecords(await window.api.listFileTranscriptions())
  }, [])

  useEffect(() => { reload() }, [reload])

  return {
    records,
    reload,
    remove: async (id: string) => {
      setRecords(await window.api.deleteFileTranscription(id))
    },
    clearAll: async () => {
      setRecords(await window.api.clearFileTranscriptions())
    }
  }
}

export function useFileTranscribeProgress() {
  const [progress, setProgress] = useState<FileTranscribeProgress | null>(null)

  useEffect(() => {
    const off = window.api.onFileTranscribeProgress(setProgress)
    return () => { off() }
  }, [])

  const reset = useCallback(() => setProgress(null), [])

  return { progress, reset }
}

export function useFileTranscribeQueue() {
  const [queueStatus, setQueueStatus] = useState<FileTranscribeQueueStatus>({
    items: [],
    isProcessing: false
  })

  useEffect(() => {
    // Fetch initial state
    void window.api.getFileTranscribeQueueStatus().then(setQueueStatus)
    // Subscribe to changes
    const off = window.api.onFileTranscribeQueueChanged(setQueueStatus)
    return () => { off() }
  }, [])

  const removeItem = useCallback(async (queueId: string) => {
    await window.api.removeFromFileTranscribeQueue(queueId)
  }, [])

  const clearQueue = useCallback(async () => {
    const status = await window.api.clearFileTranscribeQueue()
    setQueueStatus(status)
  }, [])

  const reorder = useCallback(async (queueIds: string[]) => {
    const status = await window.api.reorderFileTranscribeQueue(queueIds)
    setQueueStatus(status)
  }, [])

  return { queueStatus, removeItem, clearQueue, reorder }
}

export function useAlignmentModelStatus() {
  const [status, setStatus] = useState<AlignmentModelStatus>({ state: 'not-downloaded' })

  useEffect(() => {
    let mounted = true
    void window.api.getAlignmentModelStatus().then(s => {
      if (mounted) setStatus(s)
    })
    const off = window.api.onAlignmentModelProgress((s: AlignmentModelStatus) => setStatus(s))
    return () => { mounted = false; off() }
  }, [])

  const download = useCallback(async () => {
    const s = await window.api.downloadAlignmentModel()
    setStatus(s)
    return s
  }, [])

  const cancel = useCallback(async () => {
    const s = await window.api.cancelAlignmentModelDownload()
    setStatus(s)
    return s
  }, [])

  const remove = useCallback(async () => {
    const s = await window.api.deleteAlignmentModel()
    setStatus(s)
    return s
  }, [])

  return { status, download, cancel, delete: remove }
}

export function useLiveTranscribe() {
  const [status, setStatus] = useState<LiveTranscribeStatus>('idle')
  const [segments, setSegments] = useState<LiveTranscriptSegment[]>([])
  const [durationSec, setDurationSec] = useState<number>(0)
  const [audioLevel, setAudioLevel] = useState<number>(0)
  const [error, setError] = useState<string | null>(null)
  const [finalResult, setFinalResult] = useState<{
    correctedText: string
    recordId?: string
    llmApplied: boolean
    llmRequested: boolean
  } | null>(null)
  // Decay the level meter so it falls off naturally between events.
  const decayTimer = useRef<number | null>(null)

  useEffect(() => {
    const offStatus = window.api.onLiveTranscribeStatus((s) => {
      setStatus(s)
      if (s === 'recording') {
        // Reset when a new session begins.
        setError(null)
        setFinalResult(null)
      }
    })
    const offUpdate = window.api.onLiveTranscriptUpdate((u: LiveTranscriptUpdate) => {
      setSegments(u.segments)
      setDurationSec(u.durationSec)
      if (u.isFinal) {
        setFinalResult({
          correctedText: u.correctedText ?? u.segments.map(s => s.text).join(' '),
          recordId: u.recordId,
          llmApplied: u.llmApplied ?? false,
          llmRequested: u.llmRequested ?? false
        })
      }
    })
    const offError = window.api.onLiveTranscribeError((message) => {
      setError(message)
    })
    const offLevel = window.api.onAudioLevel((level) => {
      setAudioLevel(level)
      if (decayTimer.current) window.clearTimeout(decayTimer.current)
      decayTimer.current = window.setTimeout(() => setAudioLevel(0), 250)
    })
    return () => {
      offStatus(); offUpdate(); offError(); offLevel()
      if (decayTimer.current) window.clearTimeout(decayTimer.current)
    }
  }, [])

  const start = useCallback(async (options?: LiveTranscribeStartOptions) => {
    setSegments([])
    setDurationSec(0)
    setError(null)
    setFinalResult(null)
    return window.api.startLiveTranscribe(options)
  }, [])

  const stop = useCallback(async (runLLM: boolean) => {
    return window.api.stopLiveTranscribe({ runLLM })
  }, [])

  const cancel = useCallback(async () => {
    setSegments([])
    setDurationSec(0)
    setFinalResult(null)
    return window.api.cancelLiveTranscribe()
  }, [])

  return {
    status,
    segments,
    durationSec,
    audioLevel,
    error,
    finalResult,
    start,
    stop,
    cancel
  }
}

export function useRecordingStatus() {
  const [status, setStatus] = useState<string>('idle')
  const [lastResult, setLastResult] = useState<{
    rawText: string
    correctedText: string
    durationSeconds: number
  } | null>(null)
  const [transcriptionError, setTranscriptionError] = useState<string | null>(null)

  useEffect(() => {
    const offRecordingStatus = window.api.onRecordingStatus(setStatus)
    const offTranscriptionResult = window.api.onTranscriptionResult(result => {
      setLastResult(result as { rawText: string; correctedText: string; durationSeconds: number })
      setTranscriptionError(null)
    })
    const offTranscriptionError = window.api.onTranscriptionError((error: string) => {
      console.error(error)
      setTranscriptionError(error)
    })

    return () => {
      offRecordingStatus()
      offTranscriptionResult()
      offTranscriptionError()
    }
  }, [])

  return { status, lastResult, transcriptionError }
}
