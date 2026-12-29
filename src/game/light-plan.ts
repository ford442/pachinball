/**
 * Which lights the table has, in which order materials bind them, and which a quality tier or a small
 * light budget leaves out (#657). Pure: `LightRig` creates the lights and applies the plan.
 *
 * The plan takes no backend. WebGPU and WebGL2 differ only in how many uniform buffers they report, and
 * `computeLightBudget` caps both at what the guaranteed 12 allow, so the same tier always gives the same
 * list. Everything in it fits: no mesh has more lights than its material binds, so Babylon never has to
 * choose which ones to drop.
 *
 * A glow that is dim and local (LED strips, cabinet trim, feeders) is not a light here: it is emissive
 * geometry picked up by bloom. docs/RENDER_BUDGET.md has the measurement behind that choice.
 */

import { QualityTier } from '../game-elements/visual-palette'

export type RigLightId =
  | 'keyStatic'
  | 'keyDynamic'
  | 'hemi'
  | 'key'
  | 'rim'
  | 'bounce'
  | 'ball'
  | 'edge'
  | 'underCabinet'

/**
 * Shadow receivers (the playfield, the flipper glow strip) take the key light as two shadow-casting
 * twins; every other mesh takes the key light itself. See shadow-rig.ts.
 */
type LightScope = 'all' | 'receivers' | 'non-receivers'

interface LightSpec {
  id: RigLightId
  scope: LightScope
  /** Structural lights shape the table on every tier; accents react to the game and go first. */
  role: 'structural' | 'accent'
  /** Tiers that leave it out. */
  notOn?: readonly QualityTier[]
}

/** Most important first: this is the bind order. */
const RIG: readonly LightSpec[] = [
  { id: 'keyStatic', scope: 'receivers', role: 'structural' },
  { id: 'keyDynamic', scope: 'receivers', role: 'structural' },
  { id: 'key', scope: 'non-receivers', role: 'structural' },
  { id: 'hemi', scope: 'all', role: 'structural' },
  { id: 'rim', scope: 'all', role: 'structural' },
  { id: 'bounce', scope: 'all', role: 'structural' },
  { id: 'ball', scope: 'all', role: 'structural' },
  { id: 'edge', scope: 'all', role: 'accent' },
  { id: 'underCabinet', scope: 'all', role: 'accent', notOn: [QualityTier.LOW] },
]

/**
 * `Light.renderPriority` per light: Babylon sorts a scene's lights by it, highest first. Never 0, which
 * is what an unplanned light has, so such a light can only ever sort behind the rig.
 */
export const LIGHT_PRIORITY = Object.fromEntries(
  RIG.map(({ id }, index) => [id, RIG.length - index]),
) as Readonly<Record<RigLightId, number>>

/** Sorts a mesh's light list the way Babylon sorts the scene's. */
export function byRenderPriority(a: { renderPriority: number }, b: { renderPriority: number }): number {
  return b.renderPriority - a.renderPriority
}

export interface LightPlan {
  readonly budget: number
  readonly lights: ReadonlySet<RigLightId>
  readonly omitted: ReadonlyArray<{ id: RigLightId; reason: 'tier' | 'budget' }>
}

export function planLights(tier: QualityTier, budget: number): LightPlan {
  const lights = new Set<RigLightId>()
  const omitted: Array<{ id: RigLightId; reason: 'tier' | 'budget' }> = []
  const used = { receivers: 0, 'non-receivers': 0 }
  for (const { id, scope, notOn } of RIG) {
    if (notOn?.includes(tier)) {
      omitted.push({ id, reason: 'tier' })
      continue
    }
    const groups = scope === 'all' ? (['receivers', 'non-receivers'] as const) : [scope]
    if (groups.some((group) => used[group] >= budget)) {
      omitted.push({ id, reason: 'budget' })
      continue
    }
    for (const group of groups) used[group]++
    lights.add(id)
  }
  return { budget, lights, omitted }
}

/** The lights one mesh binds under `plan`, in bind order. */
export function boundLights(plan: LightPlan, mesh: 'receiver' | 'other'): RigLightId[] {
  const skip: LightScope = mesh === 'receiver' ? 'non-receivers' : 'receivers'
  return RIG.filter(({ id, scope }) => scope !== skip && plan.lights.has(id)).map(({ id }) => id)
}
