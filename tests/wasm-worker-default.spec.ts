import { test, expect, type Page } from '@playwright/test'
import {
  assertWasmOwnerReady,
  bootWasmOwner,
  startPlaying,
  stripIsolationHeaders,
  type GameHooks,
  type WorkerTransportProbe,
} from './helpers/wasm-owner-boot'

/**
 * #444: with no override every page — cross-origin isolated or not — runs the
 * in-process owner (only its runs replay step-exactly, so only they can be
 * verified). The Dedicated Worker of #439 is opt-in: an opted-in worker runs
 * plunger and flippers off the main thread over the shared-memory transport,
 * and one that cannot load falls back to the owner with the greppable degrade
 * marker instead of hanging boot.
 *
 * Physics is stepped by hand (render loop stopped, fixed 1/60 s dt), as in
 * wasm-worker-adventure.spec.ts: headless SwiftShader renders about one frame
 * a second. Each step yields so the worker's replies land; on the worker, a
 * read trails the command that caused it by one step.
 */

const PHYSICS_DEGRADE_MARKER = '[Bootstrap][physics-degrade]'

type DefaultHooks = GameHooks

function collectDegradeLogs(page: Page): string[] {
  const lines: string[] = []
  page.on('console', (msg) => {
    if (msg.text().includes(PHYSICS_DEGRADE_MARKER)) lines.push(msg.text())
  })
  return lines
}

/**
 * Stop the render loop and advance `steps` fixed steps; returns the max worker step ms and the
 * ball's fastest up-table speed seen.
 */
async function stepByHand(page: Page, steps: number): Promise<{ maxWorkerMs: number; maxVz: number }> {
  return page.evaluate(async (n) => {
    const g = (window as unknown as DefaultHooks).game!
    g.engine!.stopRenderLoop?.()
    // Physics-only: headless LCD re-uploads are slow.
    if (g.mapManager) g.mapManager.update = () => {}
    g.engine!.getDeltaTime = () => 1000 / 60
    let maxWorkerMs = 0
    let maxVz = -Infinity
    for (let i = 0; i < n; i++) {
      g.physicsController!.stepPhysics(g.inputManager, g.inputActions, null, null)
      maxWorkerMs = Math.max(maxWorkerMs, g.physics?.getWasmEngine?.()?.getLastWorkerStepMs?.() ?? 0)
      // Let the worker's messages (attach / step-result) land.
      await new Promise((r) => setTimeout(r, 2))
      maxVz = Math.max(maxVz, g.ballManager!.getBallBody()?.linvel().z ?? -Infinity)
    }
    return { maxWorkerMs, maxVz }
  }, steps)
}

async function readBall(page: Page) {
  return page.evaluate(() => {
    const ball = (window as unknown as GameHooks).game!.ballManager!.getBallBody()!
    const p = ball.translation()
    return { x: p.x, z: p.z, vz: ball.linvel().z }
  })
}

async function readTiming(page: Page) {
  return page.evaluate(() => {
    const physics = (window as unknown as GameHooks).game?.physics
    return {
      isolated: crossOriginIsolated,
      mode: physics?.getWasmMode?.() ?? '',
      rapierMs: physics?.getLastRapierStepMs?.() ?? -1,
      stats: (physics?.getWasmEngine?.() as WorkerTransportProbe)?.getTransportStats?.() ?? null,
      degradeReason: (window as unknown as { physicsDegradeReason?: string }).physicsDegradeReason ?? null,
    }
  })
}

test.describe('wasm-owner default, wasm-worker opt-in (#439, #444)', () => {
  test('an opted-in wasm-worker runs plunger and flipper in the worker', async ({ page }) => {
    test.setTimeout(240_000)
    const degrade = collectDegradeLogs(page)

    const boot = await bootWasmOwner(page, 'wasm-worker')
    assertWasmOwnerReady(boot, 'wasm-worker')
    await startPlaying(page)

    // Plunger: let the served ball settle in the lane, then launch it.
    let { maxWorkerMs } = await stepByHand(page, 60)
    const before = await readBall(page)
    expect(before.x > 8 && before.z < -4, `served ball must rest in the plunger lane: ${JSON.stringify(before)}`).toBe(true)
    const fired = await page.evaluate(() => (window as unknown as GameHooks).game!.inputActions!.handlePlunger!(1))
    expect(fired, 'handlePlunger must find the ball in the plunger lane').toBe(true)
    // 20 steps: well up the lane, and still in it. Any longer and the ball can reach the MagSpin
    // well at the top, which holds it, so the flipper check below would not own the ball.
    maxWorkerMs = Math.max(maxWorkerMs, (await stepByHand(page, 20)).maxWorkerMs)
    const after = await readBall(page)
    expect(after.z - before.z, 'the worker must carry the launched ball up the lane').toBeGreaterThan(2)

    // Flipper: drop the ball onto the lowered left blade, then flip, as wasm-owner-flipper.spec.ts
    // does. The pose follows the blade (hinge → tip) and sits just above it: a ball placed inside
    // the swept arc is thrown out of it at a speed that depends on what it was doing before.
    const placed = await page.evaluate(() => {
      const g = (window as any).game
      const flipper = g.gameObjects.getAllFlippers().get('left').body
      const hinge = flipper.translation()
      const tip = flipper.collider(1).translation() // collider 1 is the rounded tip
      const pose = { x: hinge.x + 0.8 * (tip.x - hinge.x), y: hinge.y, z: hinge.z + 0.8 * (tip.z - hinge.z) + 1.2 }
      const ball = g.ballManager.getBallBody()
      g.physicsController.rebuildHandleCaches?.()
      ball.setTranslation(pose, true)
      ball.setLinvel({ x: 0, y: 0, z: 0 }, true)
      ball.setAngvel({ x: 0, y: 0, z: 0 }, true)
      g.physicsController.rebuildHandleCaches?.()
      return pose
    })
    await stepByHand(page, 4)
    const onBlade = await readBall(page)
    expect(Math.hypot(onBlade.x - placed.x, onBlade.z - placed.z), 'the ball must be at the blade before the flip').toBeLessThan(0.5)
    // The keyboard host, not inputActions: an owner mode drives the hinge from the input frame.
    await page.evaluate(() => {
      const keys = (window as any).game.inputManager.getInputHandler().keyboardHost
      keys.setFlipperLeftHeld(true)
      keys.queueInput('flipperLeft', true)
    })
    const swing = await stepByHand(page, 60)
    await page.evaluate(() => {
      const keys = (window as any).game.inputManager.getInputHandler().keyboardHost
      keys.setFlipperLeftHeld(false)
      keys.queueInput('flipperLeft', false)
    })
    expect(swing.maxVz, 'the left flipper must strike the ball up the table').toBeGreaterThan(5)

    const timing = await readTiming(page)
    expect(timing.isolated, 'dev server must send COOP/COEP').toBe(true)
    expect(timing.mode).toBe('wasm-worker')
    expect(timing.rapierMs, 'Rapier must not step on the worker').toBe(0)
    expect(maxWorkerMs, 'getLastWorkerStepMs() must be measured inside the worker').toBeGreaterThan(0)
    expect(timing.stats?.transport).toBe('shared')
    expect(timing.stats?.sharedSnapshots).toBeGreaterThan(0)
    expect(timing.degradeReason).toBeNull()
    expect(degrade, 'a healthy worker boot logs no degrade marker').toEqual([])
  })

  test('isolated boot defaults to the in-process wasm-owner (#444)', async ({ page }) => {
    test.setTimeout(240_000)
    const degrade = collectDegradeLogs(page)

    const boot = await bootWasmOwner(page, 'default')
    assertWasmOwnerReady(boot, 'wasm-owner')
    await startPlaying(page)
    await stepByHand(page, 30)

    const timing = await readTiming(page)
    expect(timing.isolated, 'dev server must send COOP/COEP').toBe(true)
    expect(timing.mode).toBe('wasm-owner')
    expect(timing.rapierMs).toBe(0)
    expect(timing.degradeReason, 'the owner default is not a degrade').toBeNull()
    expect(degrade).toEqual([])
  })

  test('non-isolated boot keeps the in-process wasm-owner', async ({ page }) => {
    test.setTimeout(240_000)
    const degrade = collectDegradeLogs(page)
    await stripIsolationHeaders(page)

    const boot = await bootWasmOwner(page, 'default')
    assertWasmOwnerReady(boot, 'wasm-owner')
    await startPlaying(page)
    await stepByHand(page, 30)

    const timing = await readTiming(page)
    expect(timing.isolated).toBe(false)
    expect(timing.mode).toBe('wasm-owner')
    expect(timing.rapierMs).toBe(0)
    expect(timing.degradeReason, 'choosing the owner is not a degrade').toBeNull()
    expect(degrade).toEqual([])
  })

  test('a worker script that cannot load falls back to wasm-owner with the marker', async ({ page }) => {
    test.setTimeout(240_000)
    const degrade = collectDegradeLogs(page)
    // The worker entry only (`/src/wasm/physics-worker.ts?worker_file` in dev);
    // the client / boot / protocol modules on the main thread still load.
    await page.route((url) => url.pathname.endsWith('/physics-worker.ts'), (route) => route.abort())

    const boot = await bootWasmOwner(page, 'wasm-worker')
    assertWasmOwnerReady(boot, 'wasm-owner')
    await startPlaying(page)
    await stepByHand(page, 30)

    const timing = await readTiming(page)
    expect(timing.isolated).toBe(true)
    expect(timing.mode).toBe('wasm-owner')
    expect(timing.rapierMs).toBe(0)
    expect(timing.degradeReason).toContain(PHYSICS_DEGRADE_MARKER)
    expect(timing.degradeReason).toContain('worker')
    expect(degrade.some((line) => /worker/i.test(line))).toBe(true)
  })
})
