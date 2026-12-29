import { describe, it, expect, beforeEach } from 'vitest'
import {
  WEBGPU_DEFAULT_MAX_UNIFORM_BUFFERS_PER_STAGE,
  downgradePostProcessTier,
  isInvalidPipelineError,
  isUniformBufferLimitError,
  isWebGPUEngine,
  readMaxUniformBuffersPerStage,
  recordPostProcessTierDegrade,
  resolveWebGPUPostProcessProfile,
} from '../src/game/webgpu-post-process-profile'
import {
  getGpuDegrades,
  getGpuProbe,
  resetGpuDegradesForTests,
  setActiveGpuFeatureLevel,
} from '../src/engine/gpu-degrade-telemetry'

function mockEngine(className: string, limits?: { maxUniformBuffersPerShaderStage?: number }) {
  return {
    getClassName: () => className,
    isWebGPU: className === 'WebGPUEngine',
    currentLimits: limits,
    maxUniformBuffersPerShaderStage: limits?.maxUniformBuffersPerShaderStage,
  }
}

describe('webgpu-post-process-profile', () => {
  it('detects WebGPU engines', () => {
    expect(isWebGPUEngine(mockEngine('WebGPUEngine') as never)).toBe(true)
    expect(isWebGPUEngine(mockEngine('Engine') as never)).toBe(false)
  })

  it('reads uniform buffer cap from WebGPU limits', () => {
    const engine = mockEngine('WebGPUEngine', { maxUniformBuffersPerShaderStage: 12 })
    expect(readMaxUniformBuffersPerStage(engine as never)).toBe(12)
  })

  it('falls back to spec default when limits are missing', () => {
    const engine = mockEngine('WebGPUEngine')
    expect(readMaxUniformBuffersPerStage(engine as never)).toBe(
      WEBGPU_DEFAULT_MAX_UNIFORM_BUFFERS_PER_STAGE,
    )
  })

  it('boots at tier full on every adapter, the 12-buffer spec default included', () => {
    for (const cap of [WEBGPU_DEFAULT_MAX_UNIFORM_BUFFERS_PER_STAGE, 16, 24]) {
      const profile = resolveWebGPUPostProcessProfile(
        mockEngine('WebGPUEngine', { maxUniformBuffersPerShaderStage: cap }) as never,
      )
      expect(profile).toMatchObject({ tier: 'full', isWebGPU: true, maxUniformBuffersPerStage: cap })
    }
  })

  it('keeps full tier on WebGL2', () => {
    const profile = resolveWebGPUPostProcessProfile(mockEngine('Engine') as never)
    expect(profile.tier).toBe('full')
    expect(profile.isWebGPU).toBe(false)
  })

  it('recognizes uniform-buffer validation errors', () => {
    const message =
      'The number of uniform buffers (17) in the Vertex stage exceeds the maximum per-stage limit (12).'
    expect(isUniformBufferLimitError(message)).toBe(true)
    expect(isUniformBufferLimitError('something else')).toBe(false)
  })

  it('recognizes the errors a broken pipeline keeps raising, and nothing else', () => {
    // Dawn's wording, as Chrome reports it for every frame that still draws with the pipeline.
    expect(isInvalidPipelineError('[Invalid RenderPipeline "x"] is invalid due to a previous error.')).toBe(true)
    expect(isInvalidPipelineError('[Invalid PipelineLayout (unlabeled)] is invalid')).toBe(true)
    expect(isInvalidPipelineError('[Invalid BindGroupLayout (unlabeled)] is invalid')).toBe(true)
    expect(isInvalidPipelineError('[Invalid CommandBuffer] is invalid due to a previous error.')).toBe(false)
    expect(isInvalidPipelineError('[Invalid TextureView "sceneColor"] is invalid')).toBe(false)
    expect(isInvalidPipelineError('[Invalid BindGroup (unlabeled)] is invalid')).toBe(false)
  })

  it('steps down one tier at a time', () => {
    expect(downgradePostProcessTier('full')).toBe('conservative')
    expect(downgradePostProcessTier('conservative')).toBe('bloom-only')
    expect(downgradePostProcessTier('bloom-only')).toBe('none')
    expect(downgradePostProcessTier('none')).toBeNull()
  })
})

describe('post-process tier degrade telemetry', () => {
  beforeEach(() => {
    resetGpuDegradesForTests()
  })

  it('records each step as a tier transition, with the reason', () => {
    setActiveGpuFeatureLevel('compatibility')
    const booted = resolveWebGPUPostProcessProfile(
      mockEngine('WebGPUEngine', { maxUniformBuffersPerShaderStage: 12 }) as never,
    )
    const next = downgradePostProcessTier(booted.tier)!

    recordPostProcessTierDegrade(
      { ...booted, tier: next, reason: 'runtime validation: uniform buffers exceeds the maximum' },
      booted.tier,
    )

    const [entry] = getGpuDegrades()
    expect(entry!.path).toBe('postprocess-tier-runtime')
    expect(entry!.featureLevel).toBe('compatibility')
    expect(entry!.detail).toBe(
      'full \u2192 conservative: runtime validation: uniform buffers exceeds the maximum',
    )
  })

  it('stays quiet on the undegraded full tier, but tells the probe', () => {
    const engine = mockEngine('WebGPUEngine', { maxUniformBuffersPerShaderStage: 12 })

    recordPostProcessTierDegrade(resolveWebGPUPostProcessProfile(engine as never))

    expect(getGpuDegrades()).toHaveLength(0)
    expect(getGpuProbe()).toMatchObject({ postProcessTier: 'full', maxUniformBuffersPerShaderStage: 12 })
  })
})
