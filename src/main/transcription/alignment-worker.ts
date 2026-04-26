// SMOKE — replaced in Task 3 by the real IPC handler.
import * as ort from 'onnxruntime-node'

const [modelPath] = process.argv.slice(2)

interface ParentPortLike {
  postMessage(msg: unknown): void
  on(event: 'message', listener: (msg: unknown) => void): void
}
const parentPort = (process as unknown as { parentPort: ParentPortLike }).parentPort

async function main(): Promise<void> {
  const t0 = Date.now()
  const session = await ort.InferenceSession.create(modelPath, {
    executionProviders: ['cpu'],
    graphOptimizationLevel: 'all',
    enableCpuMemArena: false,
    enableMemPattern: false,
  })
  const loadMs = Date.now() - t0
  console.log('[align-worker] session loaded', {
    loadMs,
    inputs: session.inputNames,
    outputs: session.outputNames,
  })

  parentPort.on('message', (msg) => {
    const samples = msg instanceof Float32Array
      ? msg
      : (msg as { samples?: Float32Array })?.samples
    parentPort.postMessage({
      isFloat32: samples instanceof Float32Array,
      length: samples?.length ?? -1,
      first: samples?.[0] ?? null,
    })
    setTimeout(() => process.exit(0), 50)
  })

  parentPort.postMessage({ ready: true, loadMs })
}

main().catch((err) => {
  console.error('[align-worker] fatal', err)
  process.exit(1)
})
