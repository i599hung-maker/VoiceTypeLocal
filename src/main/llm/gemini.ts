import type { AppSettingsData, DictionaryEntry } from '../../shared/types'
import { buildCorrectionPrompt } from './prompt'

const BASE_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models'

export async function correctTranscription(
  rawText: string,
  settings: AppSettingsData,
  dictionary: DictionaryEntry[]
): Promise<string> {
  if (!settings.geminiApiKey) {
    console.log('VoiceTypePro: Gemini API key not configured')
    return rawText
  }

  const model = settings.llmModel || 'gemini-2.0-flash-lite'
  const url = `${BASE_ENDPOINT}/${model}:generateContent?key=${settings.geminiApiKey}`

  let body: Record<string, unknown>

  const activePreset = settings.isCustomPromptMode
    ? settings.customPromptPresets.find(p => p.id === settings.activeCustomPromptPresetId)
      ?? settings.customPromptPresets[0]
    : null

  if (activePreset?.prompt) {
    const userMessage = `${activePreset.prompt}\n原始文字：「${rawText}」`
    body = {
      contents: [
        { role: 'user', parts: [{ text: userMessage }] }
      ],
      generationConfig: {
        temperature: 0.3,
        maxOutputTokens: Math.max(rawText.length * 10, 2048)
      }
    }
  } else {
    const prompt = buildCorrectionPrompt(rawText, settings, dictionary)
    // Gemma models don't support systemInstruction — merge into user message
    const isGemma = model.startsWith('gemma-')
    body = {
      ...(isGemma ? {} : {
        systemInstruction: {
          parts: [{ text: prompt.system }]
        }
      }),
      contents: [
        {
          role: 'user',
          parts: [{ text: isGemma ? `${prompt.system}\n\n${prompt.user}` : prompt.user }]
        }
      ],
      generationConfig: {
        temperature: 0.3,
        maxOutputTokens: Math.max(rawText.length * 10, 2048)
      }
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
