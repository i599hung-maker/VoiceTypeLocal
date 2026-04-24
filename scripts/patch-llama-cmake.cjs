const fs = require('fs')
const path = require('path')

const cmakeFile = path.join(
  __dirname,
  '..',
  'node_modules',
  'node-llama-cpp',
  'llama',
  'CMakeLists.txt'
)
const compileFile = path.join(
  __dirname,
  '..',
  'node_modules',
  'node-llama-cpp',
  'dist',
  'bindings',
  'utils',
  'compileLLamaCpp.js'
)

let patchedAnything = false

if (fs.existsSync(cmakeFile)) {
  const source = fs.readFileSync(cmakeFile, 'utf8')
  const before = 'target_link_libraries(${PROJECT_NAME} "common")'
  const after = 'target_link_libraries(${PROJECT_NAME} "llama-common")'

  if (source.includes(before)) {
    fs.writeFileSync(cmakeFile, source.replace(before, after), 'utf8')
    console.log('[patch-llama-cmake] patched node-llama-cpp/llama/CMakeLists.txt')
    patchedAnything = true
  }
}

if (fs.existsSync(compileFile)) {
  const source = fs.readFileSync(compileFile, 'utf8')
  const before = '    if (platform === "mac" && process.arch === "arm64")\n        return cpuCount - 1;'
  const after =
    '    if (platform === "mac" && process.arch === "arm64" && gpu === "metal")\n        return 1;\n    if (platform === "mac" && process.arch === "arm64")\n        return cpuCount - 1;'

  if (source.includes(before) && !source.includes('return 1;')) {
    fs.writeFileSync(compileFile, source.replace(before, after), 'utf8')
    console.log('[patch-llama-cmake] patched node-llama-cpp parallel Metal build workaround')
    patchedAnything = true
  }
}

if (!patchedAnything) {
  console.log('[patch-llama-cmake] already patched')
}
