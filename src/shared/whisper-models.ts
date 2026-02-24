import type { WhisperModelName } from './types'

export interface WhisperModelDefinition {
  name: WhisperModelName
  label: string
  hint: string
  sizeMB: number
  recommendFor: string
  fileName: string
  downloadUrl: string
}

export const WHISPER_MODELS: WhisperModelDefinition[] = [
  {
    name: 'base',
    label: 'Base',
    hint: '最快速度，適合簡短英文指令',
    sizeMB: 142,
    recommendFor: '輕量筆電、快速備忘、英文為主的使用者',
    fileName: 'ggml-base.bin',
    downloadUrl: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin?download=true'
  },
  {
    name: 'small',
    label: 'Small',
    hint: '速度與準確度平衡，中文推薦入門款',
    sizeMB: 466,
    recommendFor: '一般使用者、中文語音輸入首選',
    fileName: 'ggml-small.bin',
    downloadUrl: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.bin?download=true'
  },
  {
    name: 'medium',
    label: 'Medium',
    hint: '高準確度，適合專業場景',
    sizeMB: 1500,
    recommendFor: '需要高辨識精度的專業工作者、會議記錄',
    fileName: 'ggml-medium.bin',
    downloadUrl: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-medium.bin?download=true'
  },
  {
    name: 'large-v3-turbo',
    label: 'Large v3 Turbo',
    hint: '最高準確度，多語言最強',
    sizeMB: 3100,
    recommendFor: '追求最佳品質、有獨顯或高階 CPU 的使用者',
    fileName: 'ggml-large-v3-turbo.bin',
    downloadUrl: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo.bin?download=true'
  }
]

export const WHISPER_MODEL_FILE_BY_NAME: Record<WhisperModelName, string> = WHISPER_MODELS.reduce(
  (acc, model) => {
    acc[model.name] = model.fileName
    return acc
  },
  {} as Record<WhisperModelName, string>
)

export const WHISPER_MODEL_URL_BY_NAME: Record<WhisperModelName, string> = WHISPER_MODELS.reduce(
  (acc, model) => {
    acc[model.name] = model.downloadUrl
    return acc
  },
  {} as Record<WhisperModelName, string>
)
