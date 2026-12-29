import { describe, expect, it } from 'vitest'
import { QualityTier } from '../src/game-elements/visual-palette'
import { boundLights, byRenderPriority, LIGHT_PRIORITY, planLights, type RigLightId } from '../src/game/light-plan'
import { computeLightBudget } from '../src/materials/light-budget'

const TIERS = [QualityTier.LOW, QualityTier.MEDIUM, QualityTier.HIGH]
const FULL = computeLightBudget(12)

/** Uniform buffers per stage as seen in the wild. */
const WEBGPU_LIMITS = [12, 16]
const WEBGL2_LIMITS = [12, 14, 15, 16, 24]

describe('planLights', () => {
  it.each(TIERS)('binds the same lights on WebGPU and WebGL2 (%s)', (tier) => {
    const expected = planLights(tier, FULL)
    for (const limit of [...WEBGPU_LIMITS, ...WEBGL2_LIMITS]) {
      const plan = planLights(tier, computeLightBudget(limit))
      for (const mesh of ['receiver', 'other'] as const) {
        expect(boundLights(plan, mesh), `limit ${limit}, ${mesh}`).toEqual(boundLights(expected, mesh))
      }
    }
  })

  it.each(TIERS)('never gives a mesh more lights than its material binds (%s)', (tier) => {
    for (let budget = 4; budget <= FULL; budget++) {
      const plan = planLights(tier, budget)
      expect(boundLights(plan, 'receiver').length).toBeLessThanOrEqual(budget)
      expect(boundLights(plan, 'other').length).toBeLessThanOrEqual(budget)
    }
  })

  it.each(TIERS)('keeps every structural light at the full budget (%s)', (tier) => {
    const structural: RigLightId[] = ['keyStatic', 'keyDynamic', 'key', 'hemi', 'rim', 'bounce', 'ball']
    const { lights, omitted } = planLights(tier, FULL)
    for (const id of structural) expect(lights.has(id), id).toBe(true)
    expect(omitted.filter(({ reason }) => reason === 'budget')).toEqual([])
  })

  it('leaves the under-cabinet glow out on LOW only', () => {
    expect(planLights(QualityTier.LOW, FULL).omitted).toEqual([{ id: 'underCabinet', reason: 'tier' }])
    expect(planLights(QualityTier.MEDIUM, FULL).omitted).toEqual([])
    expect(planLights(QualityTier.HIGH, FULL).omitted).toEqual([])
  })

  it('drops accents before structure when the budget is small, and the key light never', () => {
    const plan = planLights(QualityTier.MEDIUM, 4)
    expect(plan.omitted.map(({ id }) => id)).toEqual(['bounce', 'ball', 'edge', 'underCabinet'])
    expect(boundLights(plan, 'receiver')).toEqual(['keyStatic', 'keyDynamic', 'hemi', 'rim'])
    expect(boundLights(plan, 'other')).toEqual(['key', 'hemi', 'rim'])
  })
})

describe('light order', () => {
  it('gives every light its own priority above Babylon\'s default of 0', () => {
    const priorities = Object.values(LIGHT_PRIORITY)
    expect(new Set(priorities).size).toBe(priorities.length)
    expect(Math.min(...priorities)).toBeGreaterThan(0)
  })

  it('sorts a mesh\'s list into the plan\'s bind order', () => {
    const plan = planLights(QualityTier.HIGH, FULL)
    const list = [...plan.lights].reverse().map((id) => ({ id, renderPriority: LIGHT_PRIORITY[id] }))
    expect(list.sort(byRenderPriority).map(({ id }) => id)).toEqual([...plan.lights])
  })
})
