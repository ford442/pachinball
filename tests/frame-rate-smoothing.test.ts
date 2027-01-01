/**
 * #677: cabinet lights, LED strips, atmosphere and bumpers ease by elapsed time, not by frame count.
 * Every case holds its target still, plays the same stretch of time at several frame rates and with
 * uneven frames, and expects the same result. The screen border and the backbox border glow have
 * theirs beside their other tests.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Color3 } from '@babylonjs/core/Maths/math.color'
import { Vector3 } from '@babylonjs/core/Maths/math.vector'

vi.mock('../src/materials', () => ({ getMaterialLibrary: () => ({}) }))

import { smoothingFactor } from '../src/core/smoothing'
import { EventBus } from '../src/core/event-bus'
import { DisplayState } from '../src/display/display-types'
import { CabinetLighting, type CabinetGlow } from '../src/effects/cabinet-lighting'
import { AtmosphereController } from '../src/effects/effects-atmosphere'
import { updateCabinetLighting, updateSlotLighting, type CabinetState } from '../src/effects/effects-cabinet'
import type { TrackAmbientEffects } from '../src/effects/track-ambient-effects'
import { TRACK_THEME_PROFILES } from '../src/adventure/track-theme-profiles'
import { BumperBuilder } from '../src/objects/object-bumpers'
import { DEFAULT_ACCESSIBILITY } from '../src/game-elements/accessibility-config'
import { INTENSITY, PALETTE, QualityTier, emissive } from '../src/game-elements/visual-language'
import type { BumperVisual, BumperView } from '../src/game-elements/types'
import { frameSchedules } from './helpers/frame-schedules'

const TOLERANCE = 1e-6
const rgb = (c: { r: number; g: number; b: number }): number[] => [c.r, c.g, c.b]

/**
 * Play `seconds` on a fresh subject per schedule and compare where each ends. `start` guards against
 * a case that passes because nothing moved, and the caller picks a time short enough not to settle.
 */
function expectSameAtEveryFrameRate(seconds: number, make: () => { step: (dt: number) => void; read: () => number[] }): void {
  const ends = frameSchedules(seconds).map(({ name, frames }) => {
    const { step, read } = make()
    const start = read()
    for (const dt of frames) step(dt)
    const end = read()
    expect(Math.max(...end.map((v, i) => Math.abs(v - start[i]!))), `${name} moved`).toBeGreaterThan(0.01)
    return { name, end }
  })
  const reference = ends[0]!
  for (const { name, end } of ends.slice(1)) {
    end.forEach((v, i) => {
      expect(Math.abs(v - reference.end[i]!), `${name} against ${reference.name}, value ${i}`).toBeLessThan(TOLERANCE)
    })
  }
}

// The strips' targets breathe with the wall clock, and so does the bumper hologram's height.
beforeEach(() => { vi.spyOn(performance, 'now').mockReturnValue(100) })
afterEach(() => { vi.restoreAllMocks() })

describe('smoothingFactor', () => {
  it('covers nothing in no time, more in more time, and never the whole way past the target', () => {
    expect(smoothingFactor(5, 0)).toBe(0)
    expect(smoothingFactor(5, 1 / 60)).toBeGreaterThan(0)
    expect(smoothingFactor(5, 1 / 30)).toBeGreaterThan(smoothingFactor(5, 1 / 60))
    expect(smoothingFactor(5, 1000)).toBeLessThanOrEqual(1)
  })

  it('two frames ease exactly as far as one frame of their length', () => {
    const left = (dt: number) => 1 - smoothingFactor(8, dt)
    expect(left(0.01) * left(0.023)).toBeCloseTo(left(0.033), 12)
  })
})

describe('CabinetLighting', () => {
  const make = () => {
    const edge: CabinetGlow = { diffuse: new Color3(0, 0, 0), intensity: 0 }
    const under: CabinetGlow = { diffuse: new Color3(0, 0, 0), intensity: 0 }
    const bus = new EventBus()
    const cabinet = new CabinetLighting({} as never, {
      edgeLight: edge,
      underCabinetLight: under,
      enableScreenBorder: false,
      qualityTier: QualityTier.HIGH,
    })
    cabinet.subscribeToEvents(bus)
    return { cabinet, edge, under, bus }
  }

  it('ends in the same place at every frame rate', () => {
    expectSameAtEveryFrameRate(1, () => {
      const { cabinet, edge, under, bus } = make()
      bus.emit('display:set', DisplayState.FEVER)
      return {
        step: (dt) => cabinet.update(dt),
        read: () => [...rgb(edge.diffuse), edge.intensity, ...rgb(under.diffuse), under.intensity],
      }
    })
  })

  it('one-second frames stay between the start and the target', () => {
    const { cabinet, edge, under, bus } = make()
    bus.emit('display:set', DisplayState.FEVER)
    // Start → FEVER target, and the gain, of each light (cabinet-lighting.ts).
    const cases = [
      { light: edge, from: [0.2, 0.3, 0.8], to: [1.0, 0.6, 0.0], min: 0.5, max: 0.9, gain: 0.5 },
      { light: under, from: [0.8, 0.2, 0.8], to: [1.0, 0.5, 0.0], min: 0.3, max: 0.6, gain: 1 },
    ]
    for (let frame = 0; frame < 20; frame++) {
      cabinet.update(1.0)
      for (const { light, from, to, min, max, gain } of cases) {
        rgb(light.diffuse).forEach((v, i) => {
          expect(v).toBeGreaterThanOrEqual(Math.min(from[i]!, to[i]!))
          expect(v).toBeLessThanOrEqual(Math.max(from[i]!, to[i]!))
        })
        // The pulse multiplies by 0.4 to 1.0.
        expect(light.intensity, `frame ${frame}`).toBeGreaterThanOrEqual(0.4 * min * gain)
        expect(light.intensity, `frame ${frame}`).toBeLessThanOrEqual(max * gain)
      }
    }
  })
})

describe('LED strips', () => {
  const make = (overrides: Partial<CabinetState>) => {
    const material = { emissiveColor: new Color3(0, 0, 0) }
    const state = {
      cabinetLights: [{ mesh: {}, material }],
      decorativeLights: [],
      currentCabinetColor: PALETTE.CYAN,
      lightingMode: 'normal',
      lightingTimer: 0,
      hitFlashIntensity: 0,
      isJackpotActive: false,
      jackpotPhase: 0,
      isSolidGoldPulseActive: false,
      solidGoldPulseTimer: 0,
      slotLightMode: 'idle',
      slotLightTimer: 0,
      accessibility: DEFAULT_ACCESSIBILITY,
      scene: {},
      ...overrides,
    } as unknown as CabinetState
    return { state, read: () => rgb(material.emissiveColor) }
  }

  it.each(['normal', 'reach'] as const)('%s mode ends in the same place at every frame rate', (lightingMode) => {
    expectSameAtEveryFrameRate(0.5, () => {
      const { state, read } = make({ lightingMode })
      return { step: (dt) => updateCabinetLighting(state, dt), read }
    })
  })

  it.each(['stop', 'win'] as const)('slot %s ends in the same place at every frame rate', (slotLightMode) => {
    expectSameAtEveryFrameRate(0.5, () => {
      const { state, read } = make({ slotLightMode })
      return { step: (dt) => updateSlotLighting(state, dt), read }
    })
  })
})

describe('AtmosphereController', () => {
  const make = () => {
    const light = () => ({ diffuse: new Color3(0, 0, 0), intensity: 0, position: new Vector3(0, 0, 0) })
    const key = light()
    const rim = light()
    const bounce = light()
    const scene = { fogMode: 1, fogDensity: 1, fogColor: new Color3(1, 1, 1), clearColor: { r: 0, g: 0, b: 0, a: 1 } }
    const bloom = { bloomWeight: 0, imageProcessing: { vignetteWeight: 0 } }
    const ambient = { applyProfile: vi.fn(), update: () => 1 } as unknown as TrackAmbientEffects
    const atmosphere = new AtmosphereController(scene as never, bloom as never, ambient, DEFAULT_ACCESSIBILITY)
    atmosphere.registerSceneLights(key as never, rim as never, bounce as never)
    return {
      atmosphere,
      step: (dt: number) => atmosphere.updateAtmosphere(dt, new Vector3(0, 0, 0)),
      read: () => [
        scene.fogDensity, ...rgb(scene.fogColor),
        ...rgb(key.diffuse), key.intensity,
        ...rgb(rim.diffuse), rim.intensity,
        bounce.intensity,
        bloom.bloomWeight, bloom.imageProcessing.vignetteWeight,
      ],
    }
  }

  it('a display state ends in the same place at every frame rate', () => {
    expectSameAtEveryFrameRate(0.5, () => {
      const subject = make()
      subject.atmosphere.setAtmosphereState('FEVER')
      return subject
    })
  })

  it('a track theme, with its bloom and vignette, ends in the same place at every frame rate', () => {
    expectSameAtEveryFrameRate(0.5, () => {
      const subject = make()
      subject.atmosphere.setTrackThemeProfile(Object.values(TRACK_THEME_PROFILES)[0]!)
      return subject
    })
  })
})

describe('bumpers', () => {
  it('body, hologram and see-through shell end in the same place at every frame rate', () => {
    const builder = new BumperBuilder({} as never, {} as never, {} as never)
    // A ball behind the shell, so its visibility eases too (tests/bumper-visuals.test.ts).
    const view: BumperView = {
      eye: { x: 0, y: 16, z: -21 },
      balls: [{ translation: () => ({ x: 0, y: 0.5, z: 9 }) }],
      calm: false,
    }
    expectSameAtEveryFrameRate(0.5, () => {
      const shell = { visibility: 1, rotation: { y: 0 } }
      const hologram = {
        visibility: 1,
        rotation: { y: 0 },
        position: { y: 0 },
        scaling: { set: vi.fn() },
        material: { alpha: 0.5, emissiveColor: new Color3(0, 0, 0) },
        getChildren: () => [shell],
      }
      const visual = {
        mesh: { material: { emissiveColor: new Color3(0, 0, 0) }, scaling: { set: vi.fn(), y: 1 } },
        hologram,
        hologramAnchor: { x: 0, y: 1.8, z: 8 },
        hitTime: 0,
        sweep: 0,
        flashTimer: 0,
        currentEmissive: emissive(PALETTE.CYAN, INTENSITY.ACTIVE),
        targetEmissive: emissive(PALETTE.MAGENTA, INTENSITY.ACTIVE),
      } as unknown as BumperVisual
      return {
        step: (dt) => builder.updateBumpers(dt, [visual], view),
        read: () => [...rgb(visual.currentEmissive!), ...rgb(hologram.material.emissiveColor), hologram.visibility, shell.visibility],
      }
    })
  })
})
