import { expect, test, type Page } from '@playwright/test'
import type { Mesh } from '@babylonjs/core/Meshes/mesh'
import { WEEKS_ON_FIRE_URL, bootAndPlayWeeksOnFire, collectMachineErrors } from './weeks-on-fire'

/**
 * Drop targets on the rendered table (#658 slice 2). During play the scene is frozen (active meshes,
 * materials, shadow map), so a target that goes down has to be drawn differently without anyone
 * thawing the scene for it. A real ball knocks one down; the check reads the pose and the material
 * the mesh is drawn with, at draw time. (Not pixels: the table camera drifts between two frames.)
 */

const INDEX = 3 // 0 is the pachinko catcher; Weeks on Fire's own follow in the file's order: f, i, r, e, …

/** How the target is drawn in the next frame that draws it, and whether its collider is on. */
async function drawn(page: Page) {
  return page.evaluate((index) => new Promise<{ y: number; material: string; solid: boolean }>((resolve) => {
    const g = window.game!
    const mesh = g.scene!.meshes.filter((m) => m.name === 'playfieldTarget')[index - 1] as Mesh
    mesh.onBeforeDrawObservable.addOnce(() => resolve({
      y: mesh.getWorldMatrix().getTranslation().y,
      material: mesh.material!.name,
      solid: g.gameObjects!.getTargetBodies()[index]!.isEnabled(),
    }))
  }), INDEX)
}

const frozen = (page: Page) =>
  page.waitForFunction(() => window.game?.staticSceneGate?.getStats().state === 'frozen', undefined, { timeout: 60_000 })

test('a ball knocks a target down and the frozen scene draws it down', async ({ page }) => {
  test.setTimeout(180_000)
  const errors = collectMachineErrors(page)
  await page.setViewportSize({ width: 640, height: 720 })
  await page.goto(`${WEEKS_ON_FIRE_URL}&noopt=1`)
  await bootAndPlayWeeksOnFire(page)
  await page.evaluate(() => {
    // Finish the presentation-only fog ease, which keeps thawing the scene.
    window.game!.effects?.updateAtmosphere(0.5)
  })
  await frozen(page)
  const up = await drawn(page)
  expect(up.solid).toBe(true)

  // A real contact: the ball goes up the table into the plate, then back to the launch lane.
  await page.evaluate((index) => {
    const g = window.game!
    const ball = g.ballManager!.getBallBody()!
    const at = g.gameObjects!.getTargetBodies()[index]!.translation()
    ball.setTranslation({ x: at.x, y: -0.7, z: at.z - 1 }, true)
    ball.setLinvel({ x: 0, y: 0, z: 12 }, true)
  }, INDEX)
  await expect.poll(async () => (await drawn(page)).solid, { timeout: 30_000 }).toBe(false)
  await page.evaluate(() => {
    const ball = window.game!.ballManager!.getBallBody()!
    ball.setTranslation({ x: 10.5, y: 0.5, z: -9 }, true)
    ball.setLinvel({ x: 0, y: 0, z: 0 }, true)
  })
  const down = await drawn(page)
  expect(down.y).toBeLessThan(up.y - 1)
  expect(down.material).not.toBe(up.material)
  expect(await page.evaluate(() => window.game!.score)).toBeGreaterThan(0)

  // Frozen again with the target down, its bank stands up: drawn as before.
  await frozen(page)
  await page.evaluate(() => window.game!.gameObjects!.resetTargetBank('fire'))
  await expect.poll(() => drawn(page), { timeout: 30_000 }).toEqual(up)

  // And a magnet switched on lights its ring (#673), the same way.
  const ring = () => page.evaluate(() => new Promise<string>((resolve) => {
    const mesh = window.game!.scene!.getMeshByName('playfieldMagnet') as Mesh
    mesh.onBeforeDrawObservable.addOnce(() => resolve(mesh.material!.name))
  }))
  await frozen(page)
  const dark = await ring()
  await page.evaluate(() => window.game!.gameObjects!.setMagnet('forge', null))
  await expect.poll(ring, { timeout: 30_000 }).not.toBe(dark)
  expect(errors).toEqual([])
})
