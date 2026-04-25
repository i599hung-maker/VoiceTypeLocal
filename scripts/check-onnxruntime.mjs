import * as ort from 'onnxruntime-node'

console.log('onnxruntime-node version:', ort.env.versions.common)
console.log('available providers:', ort.env.wasm ? 'wasm available' : 'no wasm')
console.log('platform:', process.platform, process.arch)
console.log('OK')
