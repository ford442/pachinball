/**
 * WebGPU post-process tiers, and the runtime step-down between them.
 *
 * WebGPU boots at tier `full`, like WebGL2: no tier is picked from the adapter's limits. The one
 * limit that ever mattered here is `maxUniformBuffersPerShaderStage`, and every adapter has at
 * least 12 (the WebGPU default, in core and compatibility alike). The scene Frame Graph binds far
 * less: each fullscreen pass and the HIGH-only geometry pass stay within that, which
 * `tests/webgpu-uniform-buffers.spec.ts` measures on every pipeline it creates. (The old cut-off of
 * 17 was an estimate for Babylon's `DefaultRenderingPipeline`, which no longer exists, and it left
 * nearly every WebGPU player on bloom alone: 12 is also the most a D3D12 adapter reports.)
 *
 * What remains is the safety net. An overflow that does happen (a browser counting differently, a
 * node added later) arrives as an `uncapturederror`, and `PostProcessManager` steps down one level
 * at a time: `full` → `conservative` → `bloom-only` → `none`. `planSceneGraph()`
 * (scene-graph-plan.ts) turns a tier into the graph's node set.
 */

import type { Engine } from '@babylonjs/core/Engines/engine'
import type { WebGPUEngine } from '@babylonjs/core/Engines/webgpuEngine'
import { isWebGPUEngine } from '../engine/create-engine'
import { recordGpuDegrade, recordGpuProbePostProcess } from '../engine/gpu-degrade-telemetry'

/** Conservative default: WebGPU spec minimum per-stage uniform buffer count. */
export const WEBGPU_DEFAULT_MAX_UNIFORM_BUFFERS_PER_STAGE = 12

/**
 * - `full`: every node the quality tier and accessibility settings allow.
 * - `conservative`: no HIGH-only node (SSAO, SSR, motion blur), so no geometry pass.
 * - `bloom-only`: bloom alone; materials grade their own output.
 * - `none`: no graph; the camera renders straight to the canvas.
 */
export type WebGPUPostProcessTier = 'full' | 'conservative' | 'bloom-only' | 'none'

/** Highest first: a downgrade moves one place to the right. */
const TIER_ORDER: readonly WebGPUPostProcessTier[] = ['full', 'conservative', 'bloom-only', 'none']

export interface WebGPUPostProcessProfile {
  readonly isWebGPU: boolean
  readonly maxUniformBuffersPerStage: number | null
  readonly tier: WebGPUPostProcessTier
  readonly reason: string
}

/** One helper for the whole app: `AbstractEngine.isWebGPU` is public API. */
export { isWebGPUEngine }

/** Read adapter/device uniform-buffer cap when running on WebGPU. */
export function readMaxUniformBuffersPerStage(engine: Engine | WebGPUEngine): number | null {
  if (!isWebGPUEngine(engine)) return null

  const webgpu = engine as WebGPUEngine
  const fromLimits = webgpu.currentLimits?.maxUniformBuffersPerShaderStage
  if (typeof fromLimits === 'number' && fromLimits > 0) return fromLimits

  // Some engine builds expose the cap directly on the engine rather than on currentLimits.
  const fromEngine = 'maxUniformBuffersPerShaderStage' in webgpu ? webgpu.maxUniformBuffersPerShaderStage : undefined
  if (typeof fromEngine === 'number' && fromEngine > 0) return fromEngine

  return WEBGPU_DEFAULT_MAX_UNIFORM_BUFFERS_PER_STAGE
}

/** The tier a session starts on: `full`, with the adapter cap recorded for the GPU probe. */
export function resolveWebGPUPostProcessProfile(engine: Engine | WebGPUEngine): WebGPUPostProcessProfile {
  if (!isWebGPUEngine(engine)) {
    return {
      isWebGPU: false,
      maxUniformBuffersPerStage: null,
      tier: 'full',
      reason: 'WebGL2 backend — no WebGPU uniform-buffer cap',
    }
  }

  return {
    isWebGPU: true,
    maxUniformBuffersPerStage: readMaxUniformBuffersPerStage(engine),
    tier: 'full',
    reason: 'the scene graph nodes fit every WebGPU adapter',
  }
}

/**
 * Record the tier in play, and push a downgrade into the shared degrade ring buffer.
 *
 * A tier downgrade is otherwise silent while costing the player visual fidelity, so the profile's
 * `reason` is routed straight into `detail`. Tier `full` is the undegraded path and only reaches
 * the probe: it must not fill the ring buffer.
 */
export function recordPostProcessTierDegrade(
  profile: WebGPUPostProcessProfile,
  fromTier?: WebGPUPostProcessTier,
): void {
  recordGpuProbePostProcess(profile.tier, profile.maxUniformBuffersPerStage)
  if (profile.tier === 'full') return
  const transition = fromTier ? `${fromTier} \u2192 ${profile.tier}` : `tier ${profile.tier}`
  recordGpuDegrade('postprocess-tier-runtime', undefined, `${transition}: ${profile.reason}`)
}

/** True when a WebGPU validation error indicates uniform-buffer overflow. */
export function isUniformBufferLimitError(message: string): boolean {
  const lower = message.toLowerCase()
  return lower.includes('uniform buffers') && lower.includes('exceeds the maximum')
}

/**
 * True when a validation error says something is still being built or drawn with a broken pipeline.
 * Babylon caches pipelines, so an overflowing one reports its overflow once and then only this, on
 * every frame that draws with it.
 */
export function isInvalidPipelineError(message: string): boolean {
  return /\[Invalid (RenderPipeline|PipelineLayout|BindGroupLayout)\b/.test(message)
}

/** The next tier down after a runtime WebGPU validation failure; null below `none`. */
export function downgradePostProcessTier(current: WebGPUPostProcessTier): WebGPUPostProcessTier | null {
  return TIER_ORDER[TIER_ORDER.indexOf(current) + 1] ?? null
}
