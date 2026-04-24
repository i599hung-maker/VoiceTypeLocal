const fs = require('fs')
const path = require('path')
const { spawnSync } = require('child_process')

const projectRoot = path.join(__dirname, '..')
const llamaDir = path.join(projectRoot, 'node_modules', 'node-llama-cpp', 'llama')
const lastBuildPath = path.join(llamaDir, 'lastBuild.json')
const releaseTag = 'b8849'

function fail(message) {
  console.error(`[build-llama] ${message}`)
  process.exit(1)
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: projectRoot,
    stdio: 'inherit',
    shell: false,
    ...options
  })

  if (result.status !== 0) {
    process.exit(result.status ?? 1)
  }
}

function resolveRequestedGpu() {
  const cliArgIndex = process.argv.findIndex(arg => arg === '--gpu')
  const cliValue = cliArgIndex >= 0 ? process.argv[cliArgIndex + 1] : undefined
  const envValue = process.env.VOICETYPE_LLAMA_GPU
  const requested = (cliValue ?? envValue ?? '').trim().toLowerCase()

  if (requested === 'cuda' || requested === 'vulkan') return requested
  if (['false', 'off', 'none', 'disable', 'disabled', 'cpu'].includes(requested)) return 'false'

  if (process.platform === 'darwin') return 'metal'
  return 'false'
}

function detectCudaRoot() {
  const explicit = [process.env.CUDAToolkit_ROOT, process.env.CUDA_PATH].find(Boolean)
  if (explicit && fs.existsSync(explicit)) return explicit

  const toolkitRoot = path.join('C:\\', 'Program Files', 'NVIDIA GPU Computing Toolkit', 'CUDA')
  if (!fs.existsSync(toolkitRoot)) return null

  const versions = fs.readdirSync(toolkitRoot, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && /^v\d+\.\d+/.test(entry.name))
    .map(entry => entry.name)
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true, sensitivity: 'base' }))

  if (versions.length === 0) return null
  return path.join(toolkitRoot, versions[0])
}

function applyWindowsCudaEnv(env) {
  if (process.platform !== 'win32') return

  const cudaRoot = detectCudaRoot()
  if (!cudaRoot) return

  const versionMatch = /v(\d+)\.(\d+)/i.exec(path.basename(cudaRoot))
  env.CUDA_PATH = env.CUDA_PATH || cudaRoot
  env.CUDAToolkit_ROOT = env.CUDAToolkit_ROOT || cudaRoot
  env.CudaToolkitDir = env.CudaToolkitDir || `${cudaRoot}\\`

  if (versionMatch) {
    const versionKey = `CUDA_PATH_V${versionMatch[1]}_${versionMatch[2]}`
    env[versionKey] = env[versionKey] || cudaRoot
  }

  const pathEntries = [
    path.join(cudaRoot, 'bin'),
    path.join(cudaRoot, 'libnvvp'),
    env.PATH || process.env.PATH || ''
  ]

  env.PATH = pathEntries.filter(Boolean).join(';')
}

function readLastBuildMetadata() {
  if (!fs.existsSync(lastBuildPath)) return null

  try {
    const info = JSON.parse(fs.readFileSync(lastBuildPath, 'utf8'))
    if (!info?.folderName) return null

    const metadataPath = path.join(
      llamaDir,
      'localBuilds',
      info.folderName,
      'Release',
      '_nlcBuildMetadata.json'
    )

    if (!fs.existsSync(metadataPath)) return null

    return JSON.parse(fs.readFileSync(metadataPath, 'utf8'))
  } catch {
    return null
  }
}

function lastBuildMatches(metadata, requestedGpu) {
  const buildOptions = metadata?.buildOptions
  const customCmakeOptions = buildOptions?.customCmakeOptions ?? {}

  return (
    buildOptions?.gpu === (requestedGpu === 'false' ? false : requestedGpu) &&
    buildOptions?.llamaCpp?.release === releaseTag &&
    customCmakeOptions.GGML_BACKEND_DL === 'ON' &&
    customCmakeOptions.GGML_NATIVE === 'OFF'
  )
}

const requestedGpu = resolveRequestedGpu()
const env = {
  ...process.env,
  NODE_LLAMA_CPP_CMAKE_OPTION_GGML_NATIVE: 'OFF',
  NODE_LLAMA_CPP_CMAKE_OPTION_GGML_BACKEND_DL: 'ON'
}

if (requestedGpu === 'cuda') {
  applyWindowsCudaEnv(env)
}

run(process.execPath, [path.join(__dirname, 'patch-llama-cmake.cjs')], { env })

const existingMetadata = readLastBuildMetadata()
if (lastBuildMatches(existingMetadata, requestedGpu)) {
  console.log(`[build-llama] reuse existing ${requestedGpu} build for ${releaseTag}`)
} else {
  const cliPath = path.join(projectRoot, 'node_modules', 'node-llama-cpp', 'dist', 'cli', 'cli.js')
  if (!fs.existsSync(cliPath)) {
    fail(`missing node-llama-cpp CLI at ${cliPath}`)
  }

  console.log(`[build-llama] building release ${releaseTag} with gpu=${requestedGpu}`)
  run(process.execPath, [
    cliPath,
    'source',
    'download',
    '--release',
    releaseTag,
    '--gpu',
    requestedGpu,
    '--noUsageExample'
  ], { env })
}

run(process.execPath, [path.join(__dirname, 'verify-llama-build.cjs')], { env })
