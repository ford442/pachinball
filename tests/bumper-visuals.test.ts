/** The bumper presentation (#672): see-through shells, own colours at idle, calm-mode flashes. */

import { describe, it, expect, vi } from 'vitest'
import { Color3 } from '@babylonjs/core/Maths/math.color'

vi.mock('../src/materials', () => ({ getMaterialLibrary: () => ({}) }))

import { BumperBuilder, shellHidesBall } from '../src/objects/object-bumpers'
import { INTENSITY, PALETTE, emissive } from '../src/game-elements/visual-language'
import type { BumperVisual, BumperView } from '../src/game-elements/types'

const EYE = { x: 0, y: 16, z: -21 }

describe('shellHidesBall', () => {
  it('is true when the ball is behind the shell, seen from the camera', () => {
    expect(shellHidesBall(EYE, { x: 0, y: 0.5, z: 9 }, 0, 8)).toBe(true)
  })

  it('is false for a ball in front of it, beside it, or far behind where the sight line clears it', () => {
    expect(shellHidesBall(EYE, { x: 0, y: 0.5, z: 4 }, 0, 8)).toBe(false)
    expect(shellHidesBall(EYE, { x: 4, y: 0.5, z: 9 }, 0, 8)).toBe(false)
    // Far up the table the line of sight passes over the top of a near shell.
    expect(shellHidesBall(EYE, { x: 0, y: 0.5, z: 18 }, 0, 0)).toBe(false)
  })
})

function makeVisual(color: string) {
  const pillar = {
    visibility: 1,
    rotation: { y: 0 },
    position: { y: 0 },
    scaling: { set: vi.fn() },
    material: { alpha: 0.5, emissiveColor: new Color3(0, 0, 0) },
    shell: { visibility: 1, rotation: { y: 0 } },
    getChildren() {
      return [this.shell]
    },
  }
  const material = { emissiveColor: new Color3(0, 0, 0), roughness: 0, metallic: 0 }
  const initial = emissive(color, INTENSITY.ACTIVE)
  const visual = {
    mesh: { material, scaling: { set: vi.fn(), y: 1 } },
    hologram: pillar,
    hologramAnchor: { x: 0, y: 1.8, z: 8 },
    hitTime: 0,
    sweep: 0,
    color,
    ownColor: color,
    targetEmissive: initial.clone(),
    currentEmissive: initial.clone(),
    flashTimer: 0,
  }
  return { visual: visual as unknown as BumperVisual, pillar, material }
}

const builder = new BumperBuilder({} as never, {} as never, {} as never)
const view = (balls: { x: number; y: number; z: number }[], calm = false): BumperView => ({
  eye: EYE,
  balls: balls.map((p) => ({ translation: () => p })),
  calm,
})

describe('bumper visuals', () => {
  it('thins the pillar and shell while a ball is behind them, and brings them back', () => {
    const { visual, pillar } = makeVisual('#00aaff')
    for (let i = 0; i < 60; i++) builder.updateBumpers(1 / 60, [visual], view([{ x: 0, y: 0.5, z: 9 }]))
    expect(pillar.visibility).toBeCloseTo(0.2, 2)
    expect(pillar.shell.visibility).toBeCloseTo(0.2, 2)
    for (let i = 0; i < 60; i++) builder.updateBumpers(1 / 60, [visual], view([]))
    expect(pillar.shell.visibility).toBeCloseTo(1, 2)
  })

  it('gives each bumper its own colour back at IDLE', () => {
    const { visual } = makeVisual('#00aaff')
    builder.setBumperState('JACKPOT', [visual])
    expect(visual.targetEmissive).toEqual(emissive(PALETTE.MAGENTA, INTENSITY.ACTIVE))
    builder.setBumperState('IDLE', [visual])
    expect(visual.targetEmissive).toEqual(emissive('#00aaff', INTENSITY.ACTIVE))
  })

  it('flashes on entering a state, not every time it is re-applied', () => {
    const { visual } = makeVisual('#00aaff')
    builder.setBumperState('JACKPOT', [visual])
    expect(visual.flashTimer).toBeGreaterThan(0)
    visual.flashTimer = 0
    builder.setBumperState('JACKPOT', [visual])
    expect(visual.flashTimer).toBe(0)
  })

  it('adds no white on a hit in calm mode', () => {
    const red = (calm: boolean): number => {
      const { visual, material } = makeVisual('#00aaff')
      visual.hitTime = 0.2
      builder.updateBumpers(1 / 60, [visual], view([], calm))
      return material.emissiveColor.r
    }
    expect(red(true)).toBe(0)
    expect(red(false)).toBeGreaterThan(0.5)
  })
})
