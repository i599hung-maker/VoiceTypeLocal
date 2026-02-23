import { describe, it, expect, vi, beforeEach } from 'vitest'
import { correctTranscription } from '../../../src/main/llm/gemini'
import type { AppSettingsData, DictionaryEntry } from '../../../src/shared/types'
import { DEFAULT_SETTINGS } from '../../../src/shared/types'

// Mock global fetch
const mockFetch = vi.fn()
vi.stubGlobal('fetch', mockFetch)

function makeGeminiResponse(text: string) {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      candidates: [{ content: { parts: [{ text }] } }]
    })
  }
}

describe('correctTranscription', () => {
  const settings: AppSettingsData = { ...DEFAULT_SETTINGS, geminiApiKey: 'test-key' }
  const dict: DictionaryEntry[] = []

  beforeEach(() => {
    mockFetch.mockReset()
  })

  it('returns original text when API key is empty', async () => {
    const result = await correctTranscription('測試', { ...settings, geminiApiKey: '' }, dict)
    expect(result).toBe('測試')
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('calls Gemini API with correct URL and body', async () => {
    mockFetch.mockResolvedValue(makeGeminiResponse('修正後'))

    await correctTranscription('原始文字', settings, dict)

    expect(mockFetch).toHaveBeenCalledTimes(1)
    const [url, opts] = mockFetch.mock.calls[0]
    expect(url).toContain('gemini-2.5-flash:generateContent')
    expect(url).toContain('key=test-key')
    expect(opts.method).toBe('POST')

    const body = JSON.parse(opts.body)
    expect(body.generationConfig.temperature).toBe(0.3)
    expect(body.contents[0].parts[0].text).toBe('原始文字')
  })

  it('returns corrected text from API response', async () => {
    mockFetch.mockResolvedValue(makeGeminiResponse('已修正的文字'))
    const result = await correctTranscription('原始', settings, dict)
    expect(result).toBe('已修正的文字')
  })

  it('returns original text on API error', async () => {
    mockFetch.mockResolvedValue({ ok: false, status: 500, json: async () => ({}) })
    const result = await correctTranscription('原始', settings, dict)
    expect(result).toBe('原始')
  })

  it('returns original text on network error', async () => {
    mockFetch.mockRejectedValue(new Error('network'))
    const result = await correctTranscription('原始', settings, dict)
    expect(result).toBe('原始')
  })

  it('calculates maxOutputTokens as max(text.length * 10, 2048)', async () => {
    mockFetch.mockResolvedValue(makeGeminiResponse('ok'))
    const longText = 'a'.repeat(500)
    await correctTranscription(longText, settings, dict)

    const body = JSON.parse(mockFetch.mock.calls[0][1].body)
    expect(body.generationConfig.maxOutputTokens).toBe(5000)
  })
})
