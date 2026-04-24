const fs = require('fs')
const path = require('path')
const { spawnSync } = require('child_process')

const projectRoot = path.join(__dirname, '..')
const whisperDir = path.join(projectRoot, 'node_modules', 'whisper-node', 'lib', 'whisper.cpp')
const windowsDistRoot = path.join(whisperDir, 'dist', 'windows')
const windowsArtifacts = ['main.exe', 'server.exe', 'whisper.dll']
const cudaRuntimeDlls = ['cudart64_12.dll', 'cublas64_12.dll', 'cublasLt64_12.dll']

function log(message) {
  console.log(`[build-whisper] ${message}`)
}

function fail(message) {
  console.error(`[build-whisper] ${message}`)
  process.exit(1)
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: projectRoot,
    stdio: 'inherit',
    shell: false,
    ...options
  })

  if (result.error) {
    throw result.error
  }

  if (result.status !== 0) {
    throw new Error(`${command} exited with code ${result.status ?? 1}`)
  }
}

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true })
}

function resetDir(dirPath) {
  fs.rmSync(dirPath, { recursive: true, force: true })
  ensureDir(dirPath)
}

function copyFileToDir(sourcePath, destinationDir) {
  ensureDir(destinationDir)
  fs.copyFileSync(sourcePath, path.join(destinationDir, path.basename(sourcePath)))
}

function parseVariant() {
  const cliArgIndex = process.argv.findIndex(arg => arg === '--variant')
  const cliValue = cliArgIndex >= 0 ? process.argv[cliArgIndex + 1] : undefined
  const envValue = process.env.VOICETYPE_WHISPER_VARIANT
  const requested = (cliValue ?? envValue ?? '').trim().toLowerCase()

  if (requested === 'cpu' || requested === 'cuda' || requested === 'universal') {
    return requested
  }

  if (process.platform === 'win32') return 'universal'
  return 'legacy'
}

function resolveWindowsOutputDir(buildDir) {
  const candidates = [
    path.join(buildDir, 'bin', 'Release'),
    path.join(buildDir, 'Release')
  ]

  const outputDir = candidates.find(candidate => fs.existsSync(candidate))
  if (!outputDir) {
    throw new Error(`missing whisper build output under ${buildDir}`)
  }

  return outputDir
}

function findExistingFile(candidates) {
  return candidates.find(candidate => fs.existsSync(candidate)) ?? null
}

function getCudaRootCandidates() {
  const explicitRoots = [
    process.env.CUDA_PATH,
    process.env.CUDAToolkit_ROOT
  ].filter(Boolean)

  const versionedRoots = Object.entries(process.env)
    .filter(([key, value]) => key.startsWith('CUDA_PATH_') && value)
    .map(([, value]) => value)

  return [...new Set([...explicitRoots, ...versionedRoots])]
}

function resolveCudaRuntimeSources() {
  const resolved = []
  const cudaRoots = getCudaRootCandidates()

  for (const dllName of cudaRuntimeDlls) {
    const sourcePath = findExistingFile([
      path.join(whisperDir, dllName),
      ...cudaRoots.flatMap(root => [
        path.join(root, 'bin', dllName),
        path.join(root, dllName)
      ])
    ])

    if (!sourcePath) {
      return null
    }

    resolved.push(sourcePath)
  }

  return resolved
}

function copyWindowsArtifacts(sourceDir, destinationDir) {
  resetDir(destinationDir)

  for (const fileName of windowsArtifacts) {
    const sourcePath = path.join(sourceDir, fileName)
    if (!fs.existsSync(sourcePath)) {
      throw new Error(`missing ${fileName} in ${sourceDir}`)
    }
    copyFileToDir(sourcePath, destinationDir)
  }
}

function stageWindowsCpuVariant() {
  const buildDir = path.join(whisperDir, 'build-win-cpu')
  const destinationDir = path.join(windowsDistRoot, 'cpu')

  log('building Windows CPU whisper binaries')
  run('cmake', ['-S', whisperDir, '-B', buildDir, '-A', 'x64', '-DWHISPER_CUBLAS=OFF'])
  run('cmake', ['--build', buildDir, '--config', 'Release', '--target', 'main', 'server', 'whisper'])

  copyWindowsArtifacts(resolveWindowsOutputDir(buildDir), destinationDir)
  log(`staged CPU binaries -> ${destinationDir}`)
}

function stageLegacyWindowsCudaVariant() {
  const destinationDir = path.join(windowsDistRoot, 'cuda')
  const requiredFiles = [
    ...windowsArtifacts.map(fileName => path.join(whisperDir, fileName)),
    ...cudaRuntimeDlls.map(fileName => path.join(whisperDir, fileName))
  ]

  if (!requiredFiles.every(filePath => fs.existsSync(filePath))) {
    return false
  }

  resetDir(destinationDir)
  for (const sourcePath of requiredFiles) {
    copyFileToDir(sourcePath, destinationDir)
  }

  log(`reused legacy CUDA binaries -> ${destinationDir}`)
  return true
}

function stageBuiltWindowsCudaVariant() {
  const buildDir = path.join(whisperDir, 'build-win-cuda')
  const destinationDir = path.join(windowsDistRoot, 'cuda')
  const runtimeSources = resolveCudaRuntimeSources()

  if (!runtimeSources) {
    throw new Error('missing CUDA runtime DLLs; install CUDA Toolkit or provide legacy whisper CUDA binaries')
  }

  log('building Windows CUDA whisper binaries')
  run('cmake', ['-S', whisperDir, '-B', buildDir, '-A', 'x64', '-DWHISPER_CUBLAS=ON'])
  run('cmake', ['--build', buildDir, '--config', 'Release', '--target', 'main', 'server', 'whisper'])

  copyWindowsArtifacts(resolveWindowsOutputDir(buildDir), destinationDir)
  for (const runtimePath of runtimeSources) {
    copyFileToDir(runtimePath, destinationDir)
  }

  log(`staged CUDA binaries -> ${destinationDir}`)
}

function stageWindowsCudaVariant(required) {
  if (stageLegacyWindowsCudaVariant()) {
    return
  }

  try {
    stageBuiltWindowsCudaVariant()
  } catch (error) {
    if (required) {
      throw error
    }

    log(`skipping CUDA variant: ${error.message}`)
  }
}

function buildWindows(variant) {
  ensureDir(windowsDistRoot)

  if (variant === 'cpu' || variant === 'universal') {
    stageWindowsCpuVariant()
  }

  if (variant === 'cuda') {
    stageWindowsCudaVariant(true)
  }

  if (variant === 'universal') {
    stageWindowsCudaVariant(false)
  }
}

function buildLegacy() {
  log('building legacy whisper binaries')
  run('make', ['-C', whisperDir, 'server', 'main'])
}

function main() {
  if (!fs.existsSync(whisperDir)) {
    fail(`missing whisper.cpp directory at ${whisperDir}`)
  }

  const variant = parseVariant()

  try {
    if (process.platform === 'win32') {
      buildWindows(variant)
      return
    }

    buildLegacy()
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error))
  }
}

main()
