import { test, expect } from '@playwright/test'
import {
  assertWasmOwnerReady,
  bootWasmOwner,
  startPlaying,
  type GameHooks,
} from './helpers/wasm-owner-boot'

/**
 * wasm-owner flipper smoke + plunger/score feel gate.
 * Drives stepPhysics directly to avoid rAF hangs.
 */
test.describe('wasm-owner native flipper hinge', () => {
  test('each flipper swings toward the centre and up, striking the ball up the table', async ({ page }) => {
    test.setTimeout(180_000)
    const boot = await bootWasmOwner(page)
    assertWasmOwnerReady(boot)
    await startPlaying(page)

    // Everything happens in ONE evaluate: the page's own rAF loop keeps calling stepPhysics across
    // round trips, so a swing started in one evaluate can be over before the next one steps.
    // Flippers are driven through the keyboard host — in an owner mode the hinges follow the
    // input frame, and `inputActions.handleFlipper*` only plays the sound.
    const run = await page.evaluate(() => {
      const g = (window as unknown as { game?: any }).game
      const keys = g?.inputManager?.getInputHandler?.()?.keyboardHost
      if (!keys?.holdKey || !keys?.queueInput) throw new Error('InputHandler keyboardHost hooks missing')

      const origDt = g.engine.getDeltaTime.bind(g.engine)
      g.engine.getDeltaTime = () => 1000 / 60
      // Physics only, as the other hand-stepped specs: each step would re-upload the LCD table
      // texture, ~30 ms in SwiftShader (and far more on a loaded runner) over ~600 steps.
      if (g.mapManager) g.mapManager.update = () => {}
      const step = (frames: number, each?: () => void) => {
        for (let i = 0; i < frames; i++) {
          g.physicsController.stepPhysics(g.inputManager, g.inputActions, null, null)
          each?.()
        }
      }
      const hold = (side: 'left' | 'right', held: boolean) => {
        const action = side === 'left' ? 'flipperLeft' : 'flipperRight'
        keys[held ? 'holdKey' : 'releaseKey'](action, 'spec')
        keys.queueInput(action, held)
      }
      // Collider 1 is the rounded tip.
      const tip = (side: 'left' | 'right') => {
        const p = g.gameObjects.getAllFlippers().get(side).body.collider(1).translation()
        return { x: p.x as number, z: p.z as number }
      }

      const ball = g.ballManager.getBallBody()
      const place = (x: number, y: number, z: number) => {
        ball.setTranslation({ x, y, z }, true)
        ball.setLinvel({ x: 0, y: 0, z: 0 }, true)
      }

      try {
        const sides = (['left', 'right'] as const).map((side) => {
          // At rest in the shooter lane while the empty flipper swings. Left in play after the first
          // strike, the ball could reach the Prism Core, which locks it (kinematic): the second
          // strike then hit a ball that cannot move, and read vz = 0.
          place(10.5, 0.5, -9)
          hold(side, false)
          step(90)
          const rest = tip(side)
          hold(side, true)
          step(60)
          const active = tip(side)
          hold(side, false)
          step(90)

          // Drop the ball onto the lowered blade, then flip.
          const held = ball.isKinematic() as boolean
          g.physicsController.rebuildHandleCaches?.()
          place(side === 'left' ? -2.2 : 2.2, -0.25, -7.6)
          step(4)
          hold(side, true)
          let maxVz = -Infinity
          step(60, () => { maxVz = Math.max(maxVz, ball.linvel().z) })
          hold(side, false)
          return { side, rest, active, held, maxVz }
        })
        return { sides, rapierMs: g.physics.getLastRapierStepMs() as number }
      } finally {
        g.engine.getDeltaTime = origDt
      }
    })

    expect(run.rapierMs).toBe(0)
    for (const { side, rest, active, held, maxVz } of run.sides) {
      expect(Math.abs(rest.x), `${side} tip rests inward of its hinge at |x| = 4`).toBeLessThan(4)
      expect(active.z - rest.z, `${side} tip sweeps up the table`).toBeGreaterThan(2)
      expect(Math.abs(active.x), `${side} tip sweeps toward the centre`).toBeLessThan(Math.abs(rest.x))
      expect(held, `the ball is free before the ${side} strike`).toBe(false)
      expect(maxVz, `${side} flipper strikes the ball up the table`).toBeGreaterThan(5)
    }
  })

  test('plunger leaves the launch lane', async ({ page }) => {
    test.setTimeout(180_000)
    const degrade: string[] = []
    page.on('console', (msg) => {
      if (msg.text().includes('[Bootstrap][physics-degrade]')) degrade.push(msg.text())
    })

    const boot = await bootWasmOwner(page)
    assertWasmOwnerReady(boot)
    await startPlaying(page)

    const launched = await page.evaluate(() => {
      const g = (window as unknown as GameHooks).game
      const out = {
        ok: false,
        leftLane: false,
        x: 0,
        z: 0,
        engine: (window as unknown as { currentPhysicsEngine?: string }).currentPhysicsEngine ?? null,
      }
      if (!g?.physicsController || !g.engine || !g.inputActions?.handlePlunger) return out
      if (typeof g.plungerChargeLevel === 'number') g.plungerChargeLevel = 1
      g.inputActions.handlePlunger()
      const origDt = g.engine.getDeltaTime.bind(g.engine)
      g.engine.getDeltaTime = () => 1000 / 60
      try {
        for (let i = 0; i < 48; i++) {
          g.physicsController.stepPhysics(g.inputManager, g.inputActions, null, null)
        }
      } finally {
        g.engine.getDeltaTime = origDt
      }
      const t = g.ballManager?.getBallBody?.()?.translation()
      out.x = t?.x ?? 0
      out.z = t?.z ?? 0
      out.leftLane = out.z > -4 || out.x < 8
      out.ok = true
      out.engine = (window as unknown as { currentPhysicsEngine?: string }).currentPhysicsEngine ?? null
      return out
    })
    expect(launched.ok).toBe(true)
    expect(launched.engine).toBe('wasm-owner')
    expect(launched.leftLane, `ball still in lane x=${launched.x} z=${launched.z}`).toBe(true)
    expect(degrade, 'must not degrade when WASM bundle is present').toHaveLength(0)
  })

  test('bumper contact awards score', async ({ page }) => {
    test.setTimeout(180_000)
    const boot = await bootWasmOwner(page)
    assertWasmOwnerReady(boot)
    await startPlaying(page)

    const scored = await page.evaluate(() => {
      const g = (window as unknown as GameHooks).game
      const ball = g?.ballManager?.getBallBody?.()
      const bumper = g?.gameObjects?.getBumperBodies?.()?.[0]
      if (!g?.physicsController || !g.engine || !ball || !bumper) {
        return {
          ok: false,
          rapierMs: -1,
          points: 0,
          bumperHits: 0,
          raw: 0,
          lane: null as string | null,
          engine: null as string | null,
          x: 0,
          z: 0,
        }
      }
      const bp = bumper.translation()
      g.physicsController.resetBallScoreCounters?.()
      ball.setTranslation({ x: bp.x + 2.2, y: bp.y, z: bp.z }, true)
      ball.setLinvel({ x: -10, y: 0, z: 0 }, true)
      g.physicsController.rebuildHandleCaches?.()
      const origDt = g.engine.getDeltaTime.bind(g.engine)
      g.engine.getDeltaTime = () => 1000 / 60
      try {
        for (let i = 0; i < 36; i++) {
          g.physicsController.stepPhysics(g.inputManager, g.inputActions, null, null)
        }
      } finally {
        g.engine.getDeltaTime = origDt
      }
      return {
        ok: true,
        rapierMs: g.physics?.getLastRapierStepMs?.() ?? -1,
        points: g.physicsController.getPointsThisBall?.() ?? 0,
        bumperHits: g.physicsController.getBumperHitsThisBall?.() ?? 0,
        raw: g.physicsController.getRawCollisionEvents?.() ?? 0,
        lane: g.physicsController.getLastLaneHit?.() ?? null,
        engine: (window as unknown as { currentPhysicsEngine?: string }).currentPhysicsEngine ?? null,
        x: g.ballManager?.getBallBody?.()?.translation().x ?? 0,
        z: g.ballManager?.getBallBody?.()?.translation().z ?? 0,
      }
    })
    expect(scored.ok).toBe(true)
    expect(scored.engine).toBe('wasm-owner')
    expect(scored.rapierMs).toBe(0)
    const scoredSomething = scored.points > 0 || scored.bumperHits > 0 || scored.lane !== null
    expect(
      scoredSomething,
      `no score points=${scored.points} hits=${scored.bumperHits} raw=${scored.raw} lane=${scored.lane} pos=${scored.x},${scored.z}`,
    ).toBe(true)
  })
})
