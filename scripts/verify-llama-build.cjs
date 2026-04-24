const fs = require('fs')
const path = require('path')

const llamaDir = path.join(__dirname, '..', 'node_modules', 'node-llama-cpp', 'llama')
const lastBuildPath = path.join(llamaDir, 'lastBuild.json')

function fail(message) {
  console.error(`[verify-llama-build] ${message}`)
  process.exit(1)
}

if (!fs.existsSync(lastBuildPath)) {
  fail(`missing ${lastBuildPath}`)
}

const info = JSON.parse(fs.readFileSync(lastBuildPath, 'utf8'))
if (!info.folderName) {
  fail(`invalid ${lastBuildPath}: folderName missing`)
}

const buildDir = path.join(llamaDir, 'localBuilds', info.folderName)
const requiredFiles = [
  path.join(buildDir, 'buildDone.status'),
  path.join(buildDir, 'Release', 'llama-addon.node'),
  path.join(buildDir, 'Release', '_nlcBuildMetadata.json')
]

for (const file of requiredFiles) {
  if (!fs.existsSync(file)) {
    fail(`missing ${file}`)
  }
}

console.log(`[verify-llama-build] ok: ${info.folderName}`)
