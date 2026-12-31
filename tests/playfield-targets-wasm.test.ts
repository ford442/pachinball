/**
 * Drop targets on the compiled engine (#658, slice 2): a target is a static whose collider goes off
 * and on during play, which nothing else on a machine's table does. The world snapshot has to carry
 * that, and a target standing up under a ball must not hold it.
 *
 * Gated like tests/wasm-physics-parity.test.ts (bundle: tests/helpers/wasm-bundle.ts):
 *   npm run build:wasm:assert
 *   RUN_WASM_PARITY=1 npx vitest run tests/playfield-targets-wasm.test.ts
 */

import { describe, expect, it } from 'vitest'
import { GameConfig } from '../src/config'
import { FIXED_TIMESTEP } from '../src/core/sim-clock'
import { WasmOwner } from '../src/game/physics/wasm-owner'
import { authorPlayfieldTarget, PLAYFIELD_TARGET, wallPose } from '../src/table/playfield'
import { TargetBank } from '../src/table/target-bank'
import { WasmPhysicsEngine } from '../src/wasm/PhysicsModule'
import { WASM_PHYSICS_API as api } from '../src/wasm/wasm-physics-api'
import { WasmTableWorld } from '../src/wasm/wasm-table-world'
import { WasmSnapshotStatus, type WasmPhysicsModule } from '../src/wasm/wasm-types'
import { loadWasmTestModule, runWasmParity as RUN } from './helpers/wasm-bundle'

const GRAVITY = { x: 0, y: -9.81, z: -5 }
const RADIUS = GameConfig.ball.radius

/** A floor, a target across x = -2..2 at z = 0, and a ball that rolls down onto it. */
async function lane(module: WasmPhysicsModule, ballZ: number) {
  const engine = new WasmPhysicsEngine()
  await engine.load(undefined, module)
  engine.setGravity(GRAVITY.x, GRAVITY.y, GRAVITY.z)
  const world = new WasmTableWorld(engine, GRAVITY)
  const floor = world.createRigidBody(api.RigidBodyDesc.fixed().setTranslation(0, -1.5, 0))
  world.createCollider(api.ColliderDesc.cuboid(10, 0.5, 20), floor)
  const target = authorPlayfieldTarget(world, api, wallPose({ x: -2, z: 0 }, { x: 2, z: 0 }))
  const ball = world.createRigidBody(api.RigidBodyDesc.dynamic().setTranslation(0, -1 + RADIUS, ballZ))
  world.createCollider(api.ColliderDesc.ball(RADIUS).setMass(GameConfig.ball.mass), ball)
  const owner = new WasmOwner(engine, world)
  const exportTable = () => {
    owner.setTableScope(() => [floor, target])
    owner.rebuild([])
  }
  exportTable()
  const bank = new TargetBank(() => 5)
  bank.add(target, { bank: 'b', drops: true })
  const step = (n: number) => { for (let i = 0; i < n; i++) engine.step(FIXED_TIMESTEP) }
  return { engine, exportTable, target, ball, bank, step }
}

describe.skipIf(!RUN)('drop targets on the compiled engine (#658)', () => {
  it('stops the ball standing, lets it through downed, and stops it again after a reset', async () => {
    const module = await loadWasmTestModule()
    const up = await lane(module, 3)
    up.step(240)
    expect(up.ball.translation().z).toBeGreaterThan(RADIUS)

    const down = await lane(module, 3)
    down.bank.deactivate(down.target)
    down.step(240)
    expect(down.ball.translation().z).toBeLessThan(-1)

    const reset = await lane(module, 3)
    reset.bank.deactivate(reset.target)
    reset.bank.resetBank('b')
    reset.step(240)
    expect(reset.ball.translation()).toEqual(up.ball.translation())
  })

  it('a re-export of the statics keeps a downed target down', async () => {
    const t = await lane(await loadWasmTestModule(), 3)
    t.bank.deactivate(t.target)
    t.exportTable()
    t.step(240)
    expect(t.ball.translation().z).toBeLessThan(-1)
  })

  it('a snapshot carries which targets are down, both ways', async () => {
    const module = await loadWasmTestModule()
    const recorded = await lane(module, 3)
    recorded.bank.deactivate(recorded.target)
    recorded.step(10)
    const downed = recorded.engine.serializeSnapshot()!
    recorded.step(230)

    // A fresh table, target standing: the restored world has it down, and plays on bit for bit.
    const fresh = await lane(module, 3)
    const standing = fresh.engine.serializeSnapshot()!
    expect(fresh.engine.restoreSnapshot(downed)).toBe(WasmSnapshotStatus.Ok)
    fresh.step(230)
    expect(fresh.engine.serializeSnapshot()).toEqual(recorded.engine.serializeSnapshot())

    // And a downed table restored to a standing snapshot blocks again.
    expect(recorded.engine.restoreSnapshot(standing)).toBe(WasmSnapshotStatus.Ok)
    recorded.step(240)
    expect(recorded.ball.translation().z).toBeGreaterThan(RADIUS)
  })

  it('a target that stands up under a ball pushes it out and does not hold it', async () => {
    const module = await loadWasmTestModule()
    const clear = PLAYFIELD_TARGET.thickness / 2 + RADIUS
    for (const z of [-0.3, -0.1, 0, 0.1, 0.3]) {
      const t = await lane(module, z)
      t.bank.deactivate(t.target)
      t.step(1)
      t.bank.resetBank('b')
      let fastest = 0
      for (let i = 0; i < 60; i++) {
        t.step(1)
        const v = t.ball.linvel()
        fastest = Math.max(fastest, Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z))
      }
      const p = t.ball.translation()
      expect(Math.abs(p.z), `from z = ${z}`).toBeGreaterThan(clear - 0.05)
      expect(p.y, `from z = ${z}`).toBeGreaterThan(-1)
      expect(fastest, `from z = ${z}`).toBeLessThan(20)
    }
  })
})
