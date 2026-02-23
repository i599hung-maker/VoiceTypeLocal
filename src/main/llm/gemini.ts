import type { AppSettingsData, DictionaryEntry } from '../../shared/types'
import { buildCorrectionPrompt } from './prompt'

const BASE_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models'
const GEMINI_MODEL = 'gemini-2.5-flash'

export async function correctTranscription(
  rawText: string,
  settings: AppSettingsData,
  dictionary: DictionaryEntry[]
): Promise<string> {
  if (!settings.geminiApiKey) {
    console.log('VoiceTypePro: Gemini API key not configured')
    return rawText
  }

  const url = `${BASE_ENDPOINT}/${GEMINI_MODEL}:generateContent?key=${settings.geminiApiKey}`
  const prompt = buildCorrectionPrompt(rawText, settings, dictionary)

  const body = {
    systemInstruction: {
      parts: [{ text: prompt.system }]
    },
    contents: [
      {
        role: 'user',
        parts: [{ text: prompt.user }]
      }
    ],
    generationConfig: {
      temperature: 0.3,
      maxOutputTokens: Math.max(rawText.length * 10, 2048)
    }
  }

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000)
    })

    if (!response.ok) {
      console.log(`VoiceTypePro: Gemini API returned status ${response.status}`)
      return rawText
    }

    const json = await response.json()
    const text = json?.candidates?.[0]?.content?.parts?.[0]?.text
    if (typeof text === 'string') {
      const corrected = text.trim()
      return corrected || rawText
    }

    console.log('VoiceTypePro: Unexpected Gemini response format')
    return rawText
  } catch (error) {
    console.log('VoiceTypePro: Gemini request failed:', error)
    return rawText
  }
}
