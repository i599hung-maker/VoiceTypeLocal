import { useState, useEffect, useCallback } from 'react'
import type { AppSettingsData, DictionaryEntry, TranscriptionRecord } from '../../shared/types'

export function useSettings() {
  const [settings, setSettings] = useState<AppSettingsData | null>(null)

  useEffect(() => {
    window.api.getSettings().then(setSettings)
  }, [])

  const updateSetting = useCallback(async (key: string, value: unknown) => {
    await window.api.setSetting(key, value)
    setSettings(prev => prev ? { ...prev, [key]: value } : null)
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
