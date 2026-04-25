/**
 * Wav2vec2 INT8 ONNX model used for Chinese forced alignment.
 *
 * Update these constants when re-hosting the model. Both files are required.
 *
 * NOTE: The URLs below are placeholders. Replace with the actual hosted INT8
 *       ONNX before end-to-end testing (Task 15 in the implementation plan).
 *       Until then, downloads will fail; the rest of the integration can still
 *       be exercised without a working model.
 */
export const ALIGNMENT_MODEL = {
  modelFileName: 'wav2vec2-zh-cn-int8.onnx',
  vocabFileName: 'wav2vec2-zh-cn-vocab.json',
  modelUrl: 'https://huggingface.co/<ACCOUNT>/<REPO>/resolve/main/wav2vec2-zh-cn-int8.onnx?download=true',
  vocabUrl: 'https://huggingface.co/<ACCOUNT>/<REPO>/resolve/main/vocab.json?download=true',
  expectedModelBytes: 300_000_000,  // approximate, used only for progress UI
  label: '精準時間戳對齊模型',
  sizeMB: 300,
} as const
