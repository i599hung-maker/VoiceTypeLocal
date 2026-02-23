#!/usr/bin/env node

const path = require('node:path')
const { spawn } = require('node:child_process')

const args = process.argv.slice(2)
if (args.length === 0) {
  console.error('[voicetypepro] missing electron-vite command (expected: dev/preview/build)')
  process.exit(1)
}

const env = { ...process.env }
if ('ELECTRON_RUN_AS_NODE' in env) {
  delete env.ELECTRON_RUN_AS_NODE
  console.warn('[voicetypepro] removed ELECTRON_RUN_AS_NODE to run Electron in app mode')
}

const bin = path.resolve(
  __dirname,
  '..',
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'electron-vite.cmd' : 'electron-vite'
)

const child = spawn(bin, args, {
  stdio: 'inherit',
  env
})

child.on('exit', code => {
  process.exit(code ?? 0)
})

child.on('error', error => {
  console.error('[voicetypepro] failed to launch electron-vite:', error)
  process.exit(1)
})
