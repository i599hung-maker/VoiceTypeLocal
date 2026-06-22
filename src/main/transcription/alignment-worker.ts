import {
  forcedAlignSamples,
  loadAlignmentSession,
  type AlignmentSession,
  type CharTimestamp,
} from './forced-alignment'

const [modelPath, vocabPath] = process.argv.slice(2)

if (!modelPath || !vocabPath) {
  console.error('[align-worker] missing modelPath/vocabPath in argv')
  process.exit(1)
}

interface ParentPortLike {
  postMessage(msg: unknown): void
  on(event: 'message', listener: (event: unknown) => void): void
}
const parentPort = (process as unknown as { parentPort: ParentPortLike }).parentPort

interface AlignRequest {
  id: number
  type: 'align'
  samples: Float32Array
  text: string
}

type AlignResponse =
  | { id: number; ok: true; result: CharTimestamp[] }
  | { id: number; ok: false; error: string }

let session: AlignmentSession | null = null

async function ensureSession(): Promise<AlignmentSession> {
  if (session) return session
  session = await loadAlignmentSession(modelPath, vocabPath)
  return session
}

// Electron utilityProcess parentPort delivers a MessageEvent-like wrapper
// `{ data, ports }` to this listener. The actual payload sent by main is at
// `event.data`. (See spec §IPC protocol "Direction asymmetry".)
parentPort.on('message', (rawEvent) => {
  const event = rawEvent as { data?: unknown }
  const msg = (event && 'data' in event ? event.data : rawEvent) as AlignRequest
  if (!msg || msg.type !== 'align' || typeof msg.id !== 'number') {
    return
  }
  void handleAlign(msg)
})

async function handleAlign(req: AlignRequest): Promise<void> {
  let s: AlignmentSession
  try {
    s = await ensureSession()
  } catch (error) {
    // Session-load failure is fatal: post an error for THIS call, then exit
    // so main respawns rather than letting us serve an endless stream of
    // failures from a half-dead worker.
    const errMsg = error instanceof Error ? error.message : String(error)
    const response: AlignResponse = { id: req.id, ok: false, error: `session load failed: ${errMsg}` }
    parentPort.postMessage(response)
    setTimeout(() => process.exit(1), 25)
    return
  }
  try {
    const result = await forcedAlignSamples(req.samples, req.text, s)
    const response: AlignResponse = { id: req.id, ok: true, result }
    parentPort.postMessage(response)
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : String(error)
    const response: AlignResponse = { id: req.id, ok: false, error: errMsg }
    parentPort.postMessage(response)
  }
}
