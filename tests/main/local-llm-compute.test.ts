import { describe, expect, it } from 'vitest'
import { resolveLocalLlmComputeOptions } from '../../src/main/llm/compute'

describe('resolveLocalLlmComputeOptions', () => {
  it('disables GPU offload on Windows when compute type is cpu', () => {
    expect(resolveLocalLlmComputeOptions({ whisperComputeType: 'cpu' }, 'win32')).toEqual({
      requestedComputeType: 'cpu',
      gpuLayers: 0
    })
  })

  it('enables GPU offload on Windows when compute type is cuda', () => {
    expect(resolveLocalLlmComputeOptions({ whisperComputeType: 'cuda' }, 'win32')).toEqual({
      requestedComputeType: 'cuda',
      gpuLayers: 'max'
    })
  })

  it('keeps non-Windows builds on their existing automatic GPU path', () => {
    expect(resolveLocalLlmComputeOptions({ whisperComputeType: 'cpu' }, 'darwin')).toEqual({
      requestedComputeType: 'cpu',
      gpuLayers: 'max'
    })
  })
})
