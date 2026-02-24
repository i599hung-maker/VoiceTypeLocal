import * as OpenCC from 'opencc-js'

const s2tConverter = OpenCC.Converter({ from: 'cn', to: 'tw' })

const BASE_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models'
const GEMINI_ASR_MODEL = 'gemini-2.5-flash'
const GEMINI_ASR_TIMEOUT_MS = 120000

function extractGeminiText(payload: unknown): string {
  const data = payload as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>
  }

  if (!Array.isArray(data?.candidates)) return ''

  return data.candidates
    .flatMap(candidate => candidate?.content?.parts ?? [])
    .map(part => (typeof part?.text === 'string' ? part.text : ''))
    .join('\n')
    .trim()
}

export async function transcribeWithGemini(
  wavBuffer: Buffer,
  apiKey: string
): Promise<string> {
  const url = `${BASE_ENDPOINT}/${GEMINI_ASR_MODEL}:generateContent?key=${apiKey}`

  const body = {
    contents: [
      {
        role: 'user',
        parts: [
          {
            text:
              '請將這段語音逐字轉為繁體中文文字。' +
              '只輸出轉錄內容，不要補充說明、標題、清單或註解。'
          },
          {
            inlineData: {
              mimeType: 'audio/wav',
              data: wavBuffer.toString('base64')
            }
          }
        ]
      }
    ],
    generationConfig: {
      temperature: 0,
      maxOutputTokens: 4096
    }
  }

  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(GEMINI_ASR_TIMEOUT_MS)
  })

  if (!response.ok) {
    const errorBody = (await response.text()).slice(0, 1500)
    throw new Error(`Gemini Flash API 錯誤 (${response.status}): ${errorBody}`)
  }

  const json = await response.json()
  const transcript = extractGeminiText(json)
  return transcript ? s2tConverter(transcript) : ''
}
