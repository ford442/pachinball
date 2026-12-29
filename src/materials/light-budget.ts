/**
 * Per-material light budget, the same on WebGPU and WebGL2 (#657).
 *
 * Babylon binds every light as its own uniform buffer, next to the Scene, Material and Mesh ones, and
 * both backends cap uniform buffers per shader stage: WebGPU at `maxUniformBuffersPerShaderStage`
 * (12 by default, and the most a D3D12 adapter reports), WebGL2 at GL_MAX_VERTEX/FRAGMENT_UNIFORM_BLOCKS
 * (12 at least; SwiftShader 14). Past the cap WebGL2 fails to compile the material and Babylon's WebGPU
 * path drops the extra lights. `MAX_LIGHT_BUDGET` is what fits into 12, whatever more a device offers,
 * so that no device lights the table differently; `planLights` (src/game/light-plan.ts) fits the rig into it.
 *
 * Materials do not keep a cap on their own: they start at Babylon's 4, and its glTF loader raises
 * EVERY scene material to `scene.lights.length` once a glTF finishes loading. The light rig sets them
 * all to the budget, on creation and after each load.
 *
 * Pure helpers — no Babylon imports — so they unit-test without mocks.
 */

/** Scene + Material + Mesh, plus one: Babylon's leftover-uniforms buffer on WebGPU, a spare on WebGL2. */
export const RESERVED_UNIFORM_BUFFERS = 4

/** Babylon's own default for StandardMaterial / PBRMaterial; also ours where the limit is unknown. */
export const DEFAULT_LIGHT_BUDGET = 4

/** What fits next to the reserved buffers on a device that offers the guaranteed 12 and no more. */
export const MAX_LIGHT_BUDGET = 8

/** Lights a material may bind, given the tighter of the vertex / fragment uniform-buffer limits. */
export function computeLightBudget(uniformBuffersPerStage: number | null | undefined): number {
  if (!uniformBuffersPerStage || !Number.isFinite(uniformBuffersPerStage)) return DEFAULT_LIGHT_BUDGET
  const free = Math.floor(uniformBuffersPerStage) - RESERVED_UNIFORM_BUFFERS
  return Math.min(MAX_LIGHT_BUDGET, Math.max(DEFAULT_LIGHT_BUDGET, free))
}

export interface LightCappedMaterial {
  maxSimultaneousLights?: number
}

/**
 * Set `maxSimultaneousLights` to `budget`, up or down. Materials without the property (shader
 * materials) are untouched, and one already there is not written: the setter marks its meshes
 * light-dirty. Returns how many materials changed.
 */
export function applyLightBudget(materials: Iterable<LightCappedMaterial>, budget: number): number {
  let changed = 0
  for (const material of materials) {
    const current = material.maxSimultaneousLights
    if (current !== undefined && current !== budget) {
      material.maxSimultaneousLights = budget
      changed++
    }
  }
  return changed
}
