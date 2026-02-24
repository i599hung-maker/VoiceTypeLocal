import { describe, it, expect, beforeEach } from 'vitest'
import { StoreManager } from '../../src/main/store'

describe('StoreManager', () => {
  let store: StoreManager

  beforeEach(() => {
    store = new StoreManager({ isTest: true })
  })

  describe('settings', () => {
    it('returns default settings initially', () => {
      const settings = store.getSettings()
      expect(settings.geminiApiKey).toBe('')
      expect(settings.isLLMCorrectionEnabled).toBe(true)
      expect(settings.whisperModel).toBe('small')
      expect(settings.useWhisperServer).toBe(true)
      expect(settings.whisperServerAutoStandby).toBe(true)
      expect(settings.whisperServerIdleTimeoutMinutes).toBe(30)
      expect(settings.triggerHotkey).toBe('Ctrl+/')
      expect(settings.writingStyle).toBe('casual')
    })

    it('updates a single setting', () => {
      store.setSetting('geminiApiKey', 'test-key-123')
      expect(store.getSettings().geminiApiKey).toBe('test-key-123')
    })
  })

  describe('dictionary', () => {
    it('starts empty', () => {
      expect(store.getDictionary()).toEqual([])
    })

    it('adds an entry', () => {
      const entry = store.addDictEntry('台積電', 'tai ji dian', 'TSMC')
      expect(entry.term).toBe('台積電')
      expect(entry.id).toBeTruthy()
      expect(store.getDictionary()).toHaveLength(1)
    })

    it('deletes an entry', () => {
      const entry = store.addDictEntry('測試', '', '')
      store.deleteDictEntry(entry.id)
      expect(store.getDictionary()).toHaveLength(0)
    })

    it('updates an entry', () => {
      const entry = store.addDictEntry('測試', '', '')
      store.updateDictEntry({ ...entry, note: 'updated' })
      expect(store.getDictionary()[0].note).toBe('updated')
    })
  })

  describe('history', () => {
    it('starts empty', () => {
      expect(store.getHistory()).toEqual([])
    })

    it('adds a record (newest first)', () => {
      store.addHistory('raw1', 'corrected1', 2.5)
      store.addHistory('raw2', 'corrected2', 3.0)
      const history = store.getHistory()
      expect(history).toHaveLength(2)
      expect(history[0].rawText).toBe('raw2')
    })

    it('enforces 200 record limit', () => {
      for (let i = 0; i < 210; i++) {
        store.addHistory(`raw${i}`, `corrected${i}`, 1.0)
      }
      expect(store.getHistory()).toHaveLength(200)
    })

    it('clears all history', () => {
      store.addHistory('raw', 'corrected', 1.0)
      store.clearHistory()
      expect(store.getHistory()).toEqual([])
    })
  })
})
