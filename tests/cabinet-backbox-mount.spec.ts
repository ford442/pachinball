import { expect, test } from '@playwright/test'
import type { Mesh } from '@babylonjs/core/Meshes/mesh'
import type { GameTestWindow } from './game-test-handle'

type ProbeWindow = GameTestWindow

/** The display rides on the cabinet head through preset switches, and frozen frames keep the depth test. */
for (const shell of ['glTF', 'procedural'] as const) test(`the backbox display is mounted on the head of every ${shell} cabinet`, async ({ page }) => {
  if (shell === 'procedural') await page.route('**/models/cabinet/**', (route) => route.abort())
  test.setTimeout(180_000)
  await page.setViewportSize({ width: 640, height: 360 })
  await page.goto('/?renderer=webgl2&noopt=1')
  await page.waitForFunction(
    () => {
      const game = (window as ProbeWindow).game
      return !!game?.ready && game.display?.getBackboxGraphInfo().status === 'built'
    },
    undefined,
    { timeout: 120_000 },
  )

  // classic is loaded at boot, so ending on it also rebuilds a preset that was torn down.
  for (const preset of ['neo', 'vertical', 'wide', 'classic'] as const) {
    const box = await page.evaluate(async (p) => {
      const game = (window as ProbeWindow).game!
      await game.cabinetManager!.loadCabinetPreset(p)
      const bounds = (name: string) => {
        const mesh = game.scene!.getMeshByName(name)!
        mesh.computeWorldMatrix(true)
        const { minimumWorld: min, maximumWorld: max } = mesh.getBoundingInfo().boundingBox
        return { min: min.asArray(), max: max.asArray() }
      }
      return { glass: bounds('backboxComposite'), head: bounds('cabinetBackbox') }
    }, preset)
    for (const axis of [0, 1]) {
      expect(box.glass.min[axis]!, `${preset} axis ${axis}`).toBeGreaterThan(box.head.min[axis]!)
      expect(box.glass.max[axis]!, `${preset} axis ${axis}`).toBeLessThan(box.head.max[axis]!)
    }
    const gap = box.head.min[2]! - box.glass.max[2]!
    expect(gap, `${preset}: in front of the head, not adrift`).toBeGreaterThan(0)
    expect(gap, preset).toBeLessThan(2.5)
    await expect
      .poll(() => page.evaluate(() => (window as ProbeWindow).game!.scene!.getMeshByName('cabinetBackbox')!.isReady(true)), {
        message: `${preset}: the head is drawable`,
        timeout: 30_000,
      })
      .toBe(true)
  }

  // Frozen active meshes: nothing but the backbox graph itself restores the depth test it turns off.
  await page.waitForFunction(() => (window as ProbeWindow).game!.staticSceneGate?.getStats().state === 'frozen', undefined, {
    timeout: 60_000,
  })
  const depthTest = await page.evaluate(
    () =>
      new Promise<boolean>((resolve) => {
        const { scene } = (window as ProbeWindow).game!
        const gl = document.querySelector('canvas')!.getContext('webgl2')!
        const head = scene!.getMeshByName('cabinetBackbox') as Mesh
        head.onBeforeDrawObservable.addOnce(() => resolve(gl.isEnabled(gl.DEPTH_TEST)))
      }),
  )
  expect(depthTest).toBe(true)
})
