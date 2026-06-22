import { app } from 'electron'
import { appendFileSync, mkdirSync } from 'fs'
import { join } from 'path'

/**
 * Synchronous append-only log for the file-transcribe pipeline.
 *
 * Writes to `<userData>/logs/file-transcribe.log`. Uses appendFileSync
 * so entries land on disk before the next line of code runs — critical
 * for diagnosing native crashes (e.g. ONNX runtime OOM) where the JS
 * VM dies mid-call and we want the LAST log entry to point at the
 * exact step that triggered the crash.
 *
 * Tag convention: `<area>.<event>` (e.g. `alignment.window.infer.start`).
 * Payload is stringified; Errors get `message + stack`.
 */
export function fileTranscribeLog(tag: string, payload: unknown): void {
  try {
    const dir = join(app.getPath('userData'), 'logs')
    mkdirSync(dir, { recursive: true })
    const file = join(dir, 'file-transcribe.log')
    const ts = new Date().toISOString()
    const body = payload instanceof Error
      ? `${payload.message}\n${payload.stack ?? ''}`
      : typeof payload === 'string' ? payload : JSON.stringify(payload)
    appendFileSync(file, `[${ts}] ${tag} ${body}\n`)
  } catch {
    // ignore filesystem errors — better to lose a log entry than crash
  }
  // Mirror to stdout so electron-vite dev output also shows it.
  console.log(`[file-transcribe] ${tag}`, payload)
}

/**
 * Snapshot of process memory in MB, useful when logging before/after
 * a heavy native call (ONNX inference) to spot OOM trajectory.
 */
export function memSnapshotMB(): { rssMB: number; heapMB: number; externalMB: number } {
  const m = process.memoryUsage()
  return {
    rssMB: Math.round(m.rss / 1024 / 1024),
    heapMB: Math.round(m.heapUsed / 1024 / 1024),
    externalMB: Math.round(m.external / 1024 / 1024),
  }
}
