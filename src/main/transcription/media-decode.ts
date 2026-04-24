import { app } from 'electron'
import { spawn } from 'child_process'
import { existsSync, openSync, readSync, closeSync, statSync } from 'fs'
import { getBinaryPathCandidates } from '../runtime-paths'

export const FILE_TRANSCRIBE_SAMPLE_RATE = 16000

/**
 * Resolve the ffmpeg-static binary path so it works both in dev
 * (node_modules in workspace) and in the packaged .app (asarUnpacked).
 */
export function resolveFfmpegBinary(): string {
  const ext = process.platform === 'win32' ? '.exe' : ''
  const relative = `node_modules/ffmpeg-static/ffmpeg${ext}`

  const candidates = getBinaryPathCandidates(relative, {
    appPath: app.getAppPath(),
    baseDir: __dirname,
    cwd: process.cwd(),
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath
  })

  const binary = candidates.find(candidate => existsSync(candidate))
  if (!binary) {
    throw new Error('找不到 ffmpeg 執行檔，請重新安裝依賴後再試。')
  }
  return binary
}

export interface DecodeResult {
  outputPath: string
  durationSeconds: number
}

export interface DecodeOptions {
  inputPath: string
  outputPath: string
  /** 0..1 progress callback driven by ffmpeg's `out_time` in -progress pipe */
  onProgress?: (progress: number) => void
  /** Optional abort signal for cancel support */
  signal?: AbortSignal
}

/**
 * Decode any audio/video file to a 16kHz mono WAV using ffmpeg-static.
 * Streams `-progress pipe:2` so we can emit continuous progress updates.
 */
export async function decodeMediaToWav(opts: DecodeOptions): Promise<DecodeResult> {
  const binary = resolveFfmpegBinary()
  const duration = await probeMediaDurationSeconds(opts.inputPath)

  return new Promise<DecodeResult>((resolve, reject) => {
    const args = [
      '-hide_banner',
      '-loglevel', 'error',
      '-y',
      '-i', opts.inputPath,
      '-vn',
      '-ac', '1',
      '-ar', String(FILE_TRANSCRIBE_SAMPLE_RATE),
      '-f', 'wav',
      '-progress', 'pipe:2',
      '-nostats',
      opts.outputPath
    ]

    const child = spawn(binary, args, { stdio: ['ignore', 'ignore', 'pipe'] })
    let stderrTail = ''
    let lastProgress = 0

    const onAbort = (): void => {
      try { child.kill('SIGKILL') } catch { /* ignore */ }
    }
    if (opts.signal) {
      if (opts.signal.aborted) {
        onAbort()
      } else {
        opts.signal.addEventListener('abort', onAbort, { once: true })
      }
    }

    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      stderrTail = (stderrTail + chunk).slice(-2000)

      // ffmpeg -progress pipe:2 emits lines like:
      //   out_time_ms=12345678
      //   progress=continue
      //   progress=end
      if (duration > 0 && opts.onProgress) {
        const match = chunk.match(/out_time_ms=(\d+)/g)
        if (match && match.length > 0) {
          const last = match[match.length - 1]
          const ms = Number(last.slice('out_time_ms='.length))
          if (Number.isFinite(ms) && ms > 0) {
            const p = Math.max(0, Math.min(0.99, ms / 1_000_000 / duration))
            if (p > lastProgress + 0.005) {
              lastProgress = p
              opts.onProgress(p)
            }
          }
        }
      }
    })

    child.on('error', error => {
      if (opts.signal) opts.signal.removeEventListener('abort', onAbort)
      reject(error)
    })

    child.on('close', code => {
      if (opts.signal) opts.signal.removeEventListener('abort', onAbort)
      if (opts.signal?.aborted) {
        reject(new Error('cancelled'))
        return
      }
      if (code !== 0) {
        const detail = stderrTail.trim()
        reject(new Error(detail ? `ffmpeg 失敗：${detail}` : `ffmpeg 失敗 (exit ${code})`))
        return
      }
      opts.onProgress?.(1)
      resolve({ outputPath: opts.outputPath, durationSeconds: duration })
    })
  })
}

/**
 * Read the media duration by invoking ffmpeg with `-i`. We don't depend on
 * ffprobe because ffmpeg-static ships only the ffmpeg binary.
 *
 * ffmpeg -i <path> prints the duration to stderr then exits with code 1
 * ("At least one output file must be specified"). We parse the stderr.
 */
export function probeMediaDurationSeconds(inputPath: string): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    let binary: string
    try {
      binary = resolveFfmpegBinary()
    } catch (error) {
      reject(error)
      return
    }

    const child = spawn(binary, ['-hide_banner', '-i', inputPath], {
      stdio: ['ignore', 'ignore', 'pipe']
    })
    let stderr = ''

    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => { stderr += chunk })

    child.on('error', reject)
    child.on('close', () => {
      // Duration: 01:23:45.67, ...
      const match = stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/)
      if (!match) {
        reject(new Error('無法判讀檔案長度，可能不是支援的音訊/影片格式。'))
        return
      }
      const [, hh, mm, ss] = match
      const seconds = Number(hh) * 3600 + Number(mm) * 60 + Number(ss)
      if (!Number.isFinite(seconds) || seconds <= 0) {
        reject(new Error('檔案長度判讀失敗。'))
        return
      }
      resolve(seconds)
    })
  })
}

/**
 * Read-only WAV header parsing: returns sample count and sample rate for
 * the canonical little-endian PCM16 mono WAV that our decoder produces.
 * Avoids loading the whole file into memory.
 */
export interface WavInfo {
  sampleRate: number
  channels: number
  bitsPerSample: number
  numSamples: number
  dataOffset: number
  dataBytes: number
}

export function readWavInfo(filePath: string): WavInfo {
  const fd = openSync(filePath, 'r')
  try {
    const header = Buffer.alloc(128)
    readSync(fd, header, 0, header.length, 0)
    if (header.toString('ascii', 0, 4) !== 'RIFF' || header.toString('ascii', 8, 12) !== 'WAVE') {
      throw new Error('解碼後的暫存檔不是有效的 WAV 檔')
    }

    // Walk subchunks: "fmt ", "data", ...
    let offset = 12
    let sampleRate = 0
    let channels = 0
    let bitsPerSample = 0
    let dataOffset = 0
    let dataBytes = 0

    const fileSize = statSync(filePath).size

    while (offset < fileSize - 8) {
      if (offset >= header.length - 8) {
        // Need to read more of the file — re-read starting here
        const more = Buffer.alloc(16)
        readSync(fd, more, 0, more.length, offset)
        const id = more.toString('ascii', 0, 4)
        const size = more.readUInt32LE(4)
        if (id === 'data') {
          dataOffset = offset + 8
          dataBytes = size
          break
        }
        offset += 8 + size
        continue
      }

      const id = header.toString('ascii', offset, offset + 4)
      const size = header.readUInt32LE(offset + 4)
      if (id === 'fmt ') {
        channels = header.readUInt16LE(offset + 8 + 2)
        sampleRate = header.readUInt32LE(offset + 8 + 4)
        bitsPerSample = header.readUInt16LE(offset + 8 + 14)
      } else if (id === 'data') {
        dataOffset = offset + 8
        dataBytes = size
        break
      }
      offset += 8 + size
    }

    if (!sampleRate || !channels || !bitsPerSample || !dataOffset) {
      throw new Error('WAV 標頭解析失敗')
    }

    const bytesPerSample = (bitsPerSample / 8) * channels
    const numSamples = Math.floor(dataBytes / bytesPerSample)
    return { sampleRate, channels, bitsPerSample, numSamples, dataOffset, dataBytes }
  } finally {
    closeSync(fd)
  }
}

/**
 * Read a time-range slice from the decoded 16kHz mono PCM16 WAV at `filePath`
 * and wrap it in a fresh WAV header. Returns a self-contained WAV buffer
 * suitable for posting to whisper.cpp server.
 */
export function readWavSliceAsWav(
  filePath: string,
  info: WavInfo,
  startSec: number,
  endSec: number
): Buffer {
  const bytesPerSample = (info.bitsPerSample / 8) * info.channels

  const startSample = Math.max(0, Math.floor(startSec * info.sampleRate))
  const endSample = Math.min(info.numSamples, Math.ceil(endSec * info.sampleRate))
  if (endSample <= startSample) {
    throw new Error('WAV 切片範圍無效')
  }

  const byteStart = info.dataOffset + startSample * bytesPerSample
  const byteLen = (endSample - startSample) * bytesPerSample

  const pcm = Buffer.alloc(byteLen)
  const fd = openSync(filePath, 'r')
  try {
    let read = 0
    while (read < byteLen) {
      const n = readSync(fd, pcm, read, byteLen - read, byteStart + read)
      if (n <= 0) break
      read += n
    }
    if (read < byteLen) {
      // Partial read — trim buffer to what we got
      return wrapPcm16Wav(pcm.subarray(0, read), info.sampleRate, info.channels)
    }
  } finally {
    closeSync(fd)
  }

  return wrapPcm16Wav(pcm, info.sampleRate, info.channels)
}

function wrapPcm16Wav(pcm: Buffer, sampleRate: number, channels: number): Buffer {
  const bitsPerSample = 16
  const byteRate = sampleRate * channels * (bitsPerSample / 8)
  const blockAlign = channels * (bitsPerSample / 8)
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + pcm.length, 4)
  header.write('WAVE', 8)
  header.write('fmt ', 12)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(channels, 22)
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(byteRate, 28)
  header.writeUInt16LE(blockAlign, 32)
  header.writeUInt16LE(bitsPerSample, 34)
  header.write('data', 36)
  header.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([header, pcm])
}
