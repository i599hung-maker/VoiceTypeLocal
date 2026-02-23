declare module 'node-record-lpcm16' {
  import { Readable } from 'stream'

  interface RecorderInstance {
    stream(): Readable
    stop(): void
  }

  interface RecordOptions {
    sampleRate?: number
    channels?: number
    audioType?: string
    recorder?: string
  }

  interface RecordModule {
    record(options?: RecordOptions): RecorderInstance
  }

  const record: RecordModule
  export default record
}

declare module 'whisper-node' {
  interface WhisperFlagOptions {
    language?: string
    gen_file_txt?: boolean
    gen_file_subtitle?: boolean
    gen_file_vtt?: boolean
    word_timestamps?: boolean
    timestamp_size?: number
  }

  interface WhisperInvokeOptions {
    modelName?: string
    modelPath?: string
    whisperOptions?: WhisperFlagOptions
    shellOptions?: {
      silent?: boolean
    }
  }

  interface WhisperSegment {
    start?: string
    end?: string
    speech: string
  }

  export function whisper(
    filePath: string,
    options?: WhisperInvokeOptions
  ): Promise<WhisperSegment[] | undefined>
}
