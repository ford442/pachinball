/**
 * The table's incline is its gravity; adventure tracks have their own ramps and are tuned against
 * ADVENTURE_GRAVITY. Building a track swaps the gravity, clearing it puts the table's back.
 */

import { describe, it, expect } from 'vitest'
import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import type { Scene } from '@babylonjs/core/scene'

import { TrackBuilder } from '../src/adventure/track-builder'
import { PhysicsConfig } from '../src/config/physics'
import { ADVENTURE_GRAVITY, GRAVITY } from '../src/core/collision-groups'
import { WasmTableWorld } from '../src/wasm/wasm-table-world'
import { WASM_PHYSICS_API } from '../src/wasm/wasm-physics-api'
import type { TrackDefinition } from '../src/schemas/track'
import { makeFakeWasmEngine, asSimEngine } from './helpers/fake-wasm-engine'

class GravityBuilder extends TrackBuilder {
  build(def: TrackDefinition): void {
    this.currentStartPos = new Vector3(0, 0, 0)
    this.buildFromDefinition(def)
  }

  clear(): void {
    this.restoreTrackGravity()
  }
}

function makeRig() {
  const world = new WasmTableWorld(asSimEngine(makeFakeWasmEngine()), GRAVITY)
  return { world, builder: new GravityBuilder({} as Scene, world, WASM_PHYSICS_API) }
}

const track = (gravityMultiplier?: number) => ({ segments: [], gravityMultiplier }) as unknown as TrackDefinition

describe('adventure track gravity', () => {
  // Two literals: importing one from the other moves a whole chunk into the entry bundle.
  it('PhysicsConfig carries the same table gravity', () => {
    expect(PhysicsConfig.global.gravity).toEqual(GRAVITY)
  })

  it('a track runs on the adventure baseline, not the table incline', () => {
    const { world, builder } = makeRig()
    builder.build(track())
    expect(world.gravity).toEqual(ADVENTURE_GRAVITY)
    builder.clear()
    expect(world.gravity).toEqual(GRAVITY)
  })

  it('a track multiplier scales the adventure baseline', () => {
    const { world, builder } = makeRig()
    builder.build(track(0.5))
    expect(world.gravity).toEqual({ x: 0, y: -9.81 / 2, z: -2.5 })
    builder.clear()
    expect(world.gravity).toEqual(GRAVITY)
  })
})
