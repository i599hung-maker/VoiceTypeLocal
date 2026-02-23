import * as OpenCC from 'opencc-js'

const s2tConverter = OpenCC.Converter({ from: 'cn', to: 'tw' })

export async function transcribeWithOpenAI(
  wavBuffer: Buffer,
  apiKey: string
): Promise<string> {
  const blob = new Blob([wavBuffer], { type: 'audio/wav' })
  const formData = new FormData()
  formData.append('file', blob, 'recording.wav')
  formData.append('model', 'whisper-1')
  formData.append('language', 'zh')

  const response = await fetch('https://api.openai.com/v1/audio/transcriptions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}` },
    body: formData
  })

  if (!response.ok) {
    const body = await response.text()
    throw new Error(`OpenAI Whisper API 錯誤 (${response.status}): ${body}`)
  }

  const result = await response.json() as { text?: string }
  const text = (result.text || '').trim()
  return text ? s2tConverter(text) : ''
}
