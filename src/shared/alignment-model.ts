/**
 * Wav2vec2 INT8 ONNX model used for Chinese forced alignment.
 *
 * Both files are required: the model itself (.onnx) and the tokenizer
 * vocab (.json). They are hosted on HuggingFace as a public dataset.
 *
 * Source model: jonatasgrosman/wav2vec2-large-xlsr-53-chinese-zh-cn
 * Quantization: INT8 dynamic (via onnxruntime quantize_dynamic)
 */
export const ALIGNMENT_MODEL = {
  modelFileName: 'wav2vec2-zh-cn-int8.onnx',
  vocabFileName: 'wav2vec2-zh-cn-vocab.json',
  modelUrl: 'https://huggingface.co/jaredho/wav2vec2-zh-int8/resolve/main/wav2vec2-zh-int8.onnx',
  vocabUrl: 'https://huggingface.co/jaredho/wav2vec2-zh-int8/resolve/main/vocab.json',
  expectedModelBytes: 358_575_081,  // actual content-length, used for progress UI
  label: '精準時間戳對齊模型',
  sizeMB: 342,
} as const
