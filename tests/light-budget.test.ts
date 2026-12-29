import { describe, expect, it } from 'vitest'
import {
  applyLightBudget,
  computeLightBudget,
  DEFAULT_LIGHT_BUDGET,
  MAX_LIGHT_BUDGET,
  RESERVED_UNIFORM_BUFFERS,
} from '../src/materials/light-budget'

describe('computeLightBudget', () => {
  it('leaves room for the scene, material and mesh buffers and a spare', () => {
    expect(RESERVED_UNIFORM_BUFFERS).toBe(4)
    expect(computeLightBudget(12)).toBe(8) // the WebGPU default and the WebGL2 minimum
    expect(computeLightBudget(10)).toBe(6)
  })

  it('gives a device with more buffers no more lights, so every device draws the same table', () => {
    for (const limit of [12, 14, 15, 16, 24, 72]) expect(computeLightBudget(limit)).toBe(MAX_LIGHT_BUDGET)
  })

  it('never goes below the Babylon default, and uses it when the engine reports no limit', () => {
    for (const limit of [0, 6, Number.NaN, null]) expect(computeLightBudget(limit)).toBe(DEFAULT_LIGHT_BUDGET)
  })
})

describe('applyLightBudget', () => {
  it('raises Babylon\'s default and lowers what the glTF loader raised', () => {
    const materials = [{ maxSimultaneousLights: 19 }, { maxSimultaneousLights: 4 }, { maxSimultaneousLights: 8 }]
    applyLightBudget(materials, 8)
    expect(materials.map((m) => m.maxSimultaneousLights)).toEqual([8, 8, 8])
  })

  it('leaves a material without a light cap alone', () => {
    const shader = {}
    applyLightBudget([shader], 8)
    expect(shader).toEqual({})
  })

  it('writes nothing to a material already at the budget: the setter marks every submesh light-dirty', () => {
    let writes = 0
    const material = {
      get maxSimultaneousLights() { return 8 },
      set maxSimultaneousLights(_: number) { writes++ },
    }
    applyLightBudget([material], 8)
    expect(writes).toBe(0)
  })
})
