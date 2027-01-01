/**
 * Playfield magnets on the compiled engine (#673): a magnet catches a ball at table speed and lets go
 * of it, and a world lost in the middle of a hold and rebuilt from its snapshot finishes the hold on
 * the same step, its target bank still down.
 *
 * Gated like tests/wasm-physics-parity.test.ts (bundle: tests/helpers/wasm-bundle.ts):
 *   npm run build:wasm:assert
 *   RUN_WASM_PARITY=1 npx vitest run tests/playfield-magnets-wasm.test.ts
 */

import { describe, expect, it } from 'vitest'
import { GameConfig } from '../src/config'
import { GRAVITY } from '../src/core/collision-groups'
import { FIXED_TIMESTEP } from '../src/core/sim-clock'
import { WasmOwner } from '../src/game/physics/wasm-owner'
import type { Playfield } from '../src/schemas/playfield'
import { HeadlessTable } from '../src/sim/headless-table'
import { DEFAULT_MAGNET, MAGNET_HOLD_RADIUS } from '../src/table/magnet-bank'
import { WasmPhysicsEngine } from '../src/wasm/PhysicsModule'
import { WASM_PHYSICS_API as api } from '../src/wasm/wasm-physics-api'
import { WasmTableWorld } from '../src/wasm/wasm-table-world'
import { WasmSnapshotStatus } from '../src/wasm/wasm-types'
import { loadWasmTestModule, runWasmParity as RUN } from './helpers/wasm-bundle'

const PLAYFIELD: Playfield = {
  omit: ['bumpers', 'pins'],
  elements: [
    { kind: 'target', from: { x: -6, z: 3 }, to: { x: -4, z: 3 }, bank: 'b' },
    { kind: 'magnet', x: 0, z: 5, id: 'm' },
  ],
}

/** The playfield's target and magnet, and a ball rolling down past x = `x` on the owner's ground plane. */
async function table(x: number, speed: number) {
  const engine = new WasmPhysicsEngine()
  await engine.load(undefined, await loadWasmTestModule())
  engine.setGravity(GRAVITY.x, GRAVITY.y, GRAVITY.z)
  const world = new WasmTableWorld(engine, GRAVITY)
  const objects = new HeadlessTable(world, api)
  objects.createPachinkoField(null)
  objects.rebuildMutableToys(null, PLAYFIELD)
  const ball = world.createRigidBody(api.RigidBodyDesc.dynamic().setTranslation(x, GameConfig.ball.radius, 9))
  world.createCollider(
    api.ColliderDesc.ball(GameConfig.ball.radius).setMass(GameConfig.ball.mass).setFriction(GameConfig.ball.friction).setRestitution(GameConfig.ball.restitution),
    ball,
  )
  ball.setLinvel({ x: 0, y: 0, z: -speed }, true)
  const owner = new WasmOwner(engine, world)
  owner.setTableScope(() => objects.getWasmExportBodies())
  owner.rebuild([])
  /** Steps until a hold completes (null: it never did in `n`). */
  const run = (n: number): number | null => {
    let captured: number | null = null
    for (let i = 0; i < n; i++) {
      engine.step(FIXED_TIMESTEP)
      if (objects.updateMagnets([ball]).length > 0) captured ??= i + 1
    }
    return captured
  }
  const away = () => {
    const p = ball.translation()
    return Math.sqrt(p.x ** 2 + (p.y - GameConfig.ball.radius) ** 2 + (p.z - 5) ** 2)
  }
  return { engine, objects, ball, run, away }
}

describe.skipIf(!RUN)('playfield magnets on the compiled engine (#673)', () => {
  it('a magnet that is off does nothing to a ball', async () => {
    const t = await table(0.5, 8)
    expect(t.run(120)).toBeNull()
    expect(t.ball.translation().z).toBeLessThan(-4)
  })

  it.each([
    ['dead centre, slow', 0, 3], ['off centre', 0.8, 8], ['the other side', -1.2, 12], ['fast', 0.3, 20],
  ])('catches a ball coming in %s, and lets go of it', async (_, x, speed) => {
    const t = await table(x, speed)
    t.objects.setMagnet('m', null)
    const captured = t.run(240)
    expect(captured).toBeGreaterThan(DEFAULT_MAGNET.holdTicks)
    expect(captured).toBeLessThan(150)
    expect(t.away()).toBeLessThan(MAGNET_HOLD_RADIUS / 2)
    t.objects.setMagnet('m', 0)
    t.ball.applyImpulse({ x: 0, y: 0, z: -10 }, true)
    t.run(30)
    expect(t.ball.translation().z).toBeLessThan(1)
  })

  it('a pulse that ends lets the ball roll on', async () => {
    const t = await table(0.5, 8)
    t.objects.setMagnet('m', 100)
    t.run(99)
    expect(t.away()).toBeLessThan(MAGNET_HOLD_RADIUS)
    t.run(91)
    expect(t.ball.translation().z).toBeLessThan(2)
  })

  it('a world lost mid-hold and rebuilt from its snapshot finishes the hold on the same step, bank down', async () => {
    const start = async () => {
      const t = await table(0.8, 8)
      t.objects.setMagnet('m', null)
      t.objects.deactivateTarget(t.objects.getTargetBodies()[1]!)
      return t
    }
    const control = await start()
    const captured = control.run(200)!
    const end = control.engine.serializeSnapshot()

    // What the worker client does when its worker dies (PhysicsCommandLog): the C++ world goes, the
    // table's own state — how long the ball has been held, which targets are down — stays.
    const t = await start()
    const standing = (await table(0.8, 8)).engine.serializeSnapshot()!
    const before = captured - 10
    expect(t.run(before)).toBeNull()
    expect(t.away()).toBeLessThan(MAGNET_HOLD_RADIUS)
    const mid = t.engine.serializeSnapshot()!
    expect(t.engine.restoreSnapshot(standing)).toBe(WasmSnapshotStatus.Ok)
    expect(t.engine.serializeSnapshot()).not.toEqual(mid)
    expect(t.engine.restoreSnapshot(mid)).toBe(WasmSnapshotStatus.Ok)
    expect(t.run(200 - before)).toBe(10)
    expect(t.engine.serializeSnapshot()).toEqual(end)

    // And in a table that never heard of any of it, the blob alone has the magnet pulling and the target down.
    const fresh = await table(0.8, 8)
    expect(fresh.engine.restoreSnapshot(mid)).toBe(WasmSnapshotStatus.Ok)
    fresh.run(200 - before)
    expect(fresh.engine.serializeSnapshot()).toEqual(end)
  })
})
