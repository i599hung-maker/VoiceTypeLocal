import { describe, it, expect } from 'vitest'
import { buildCorrectionPrompt } from '../../../src/main/llm/prompt'
import type { AppSettingsData, DictionaryEntry } from '../../../src/shared/types'
import { DEFAULT_SETTINGS } from '../../../src/shared/types'

function makeSettings(overrides: Partial<AppSettingsData> = {}): AppSettingsData {
  return { ...DEFAULT_SETTINGS, ...overrides }
}

describe('buildCorrectionPrompt', () => {
  it('always includes base correction module', () => {
    const result = buildCorrectionPrompt('測試文字', makeSettings(), [])
    expect(result.system).toContain('語音辨識後處理器')
    expect(result.system).toContain('絕對規則')
    expect(result.user).toBe('修正以下語音辨識文字：測試文字')
  })

  it('includes punctuation module when enabled', () => {
    const result = buildCorrectionPrompt('測試', makeSettings({ autoPunctuation: true }), [])
    expect(result.system).toContain('標點符號')
  })

  it('excludes punctuation module when disabled', () => {
    const result = buildCorrectionPrompt('測試', makeSettings({ autoPunctuation: false }), [])
    expect(result.system).not.toContain('標點符號')
  })

  it('includes filler word removal when enabled', () => {
    const result = buildCorrectionPrompt('測試', makeSettings({ removeFillerWords: true }), [])
    expect(result.system).toContain('清理贅詞')
  })

  it('includes self-correction module when enabled', () => {
    const result = buildCorrectionPrompt('測試', makeSettings({ autoCorrectSelf: true }), [])
    expect(result.system).toContain('自我修正')
  })

  it('includes formatting module when enabled', () => {
    const result = buildCorrectionPrompt('測試', makeSettings({ autoFormatting: true }), [])
    expect(result.system).toContain('排版格式')
  })

  it('injects personal dictionary entries', () => {
    const dict: DictionaryEntry[] = [
      { id: '1', term: '台積電', pronunciation: '', note: 'TSMC 半導體公司' }
    ]
    const result = buildCorrectionPrompt('測試', makeSettings(), dict)
    expect(result.system).toContain('個人詞典')
    expect(result.system).toContain('台積電')
  })

  it('applies correct writing style', () => {
    const formal = buildCorrectionPrompt('測試', makeSettings({ writingStyle: 'formal' }), [])
    expect(formal.system).toContain('正式書面語')

    const pro = buildCorrectionPrompt('測試', makeSettings({ writingStyle: 'professional' }), [])
    expect(pro.system).toContain('專業簡潔')

    const casual = buildCorrectionPrompt('測試', makeSettings({ writingStyle: 'casual' }), [])
    expect(casual.system).toContain('日常自然')
  })
})
