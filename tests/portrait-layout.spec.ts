/**
 * A portrait phone gets the whole screen (#672): the game fills it, the touch buttons sit in a strip
 * below the table so none can cover a flipper in any cabinet, and turning the phone back restores the
 * landscape view.
 */

import { test, expect, devices, type Page } from '@playwright/test'
import type { BootedGameWindow } from './game-test-handle'

const WIDTH = 412
const HEIGHT = 839
const CABINETS = ['classic', 'neo', 'vertical', 'wide'] as const
const BUTTONS = ['#touch-left', '#touch-right', '#touch-plunger', '#touch-nudge']

test.use({ ...devices['Pixel 7'], viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 })

interface Box {
  left: number
  top: number
  right: number
  bottom: number
}

const overlaps = (a: Box, b: Box): boolean => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
const contains = (outer: Box, inner: Box): boolean =>
  inner.left >= outer.left && inner.top >= outer.top && inner.right <= outer.right && inner.bottom <= outer.bottom

/** The canvas, the flippers and the table's corners, all in CSS pixels, after the next frame. */
function measure(page: Page): Promise<{ canvas: Box; flippers: Box[]; table: Box }> {
  return page.evaluate(
    () =>
      new Promise<{ canvas: Box; flippers: Box[]; table: Box }>((resolve, reject) => {
        const game = (window as BootedGameWindow).game!
        const read = (): void => {
          const rect = game.engine.getRenderingCanvas()!.getBoundingClientRect()
          const m = game.scene.getTransformMatrix().m
          const boxOf = (points: Array<{ x: number; y: number; z: number }>): Box => {
            const projected = points.map(({ x, y, z }) => {
              const w = x * m[3]! + y * m[7]! + z * m[11]! + m[15]!
              const sx = (x * m[0]! + y * m[4]! + z * m[8]! + m[12]!) / w
              const sy = (x * m[1]! + y * m[5]! + z * m[9]! + m[13]!) / w
              return [rect.left + ((sx + 1) / 2) * rect.width, rect.top + ((1 - sy) / 2) * rect.height] as const
            })
            const xs = projected.map((p) => p[0])
            const ys = projected.map((p) => p[1])
            return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) }
          }
          const flippers = [...game.gameObjects.getAllFlippers().values()].map(({ mesh }) =>
            boxOf(mesh.getChildMeshes().flatMap((child) => child.getBoundingInfo().boundingBox.vectorsWorld)),
          )
          resolve({
            canvas: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
            flippers,
            // Side wall to side wall (the plunger lane included), flipper line to back wall.
            table: boxOf([-10, 11.5].flatMap((x) => [-7, 20].map((z) => ({ x, y: 0, z })))),
          })
        }
        // A throw inside the render loop would only log, and leave the spec waiting.
        game.engine.onEndFrameObservable.addOnce(() => {
          try {
            read()
          } catch (error) {
            reject(error instanceof Error ? error : new Error(String(error)))
          }
        })
      }),
  )
}

async function boot(page: Page): Promise<void> {
  await page.goto('/?renderer=webgl2')
  await page.waitForFunction(() => !!(window as BootedGameWindow).game?.ready, undefined, { timeout: 90_000 })
  await page.evaluate(async () => {
    await (window as BootedGameWindow).game!.startGame()
  })
  await expect(page.locator('#touch-left')).toBeVisible()
}

test.describe('Portrait phone layout', () => {
  test.setTimeout(240_000)

  test('fills the screen, with no button over a flipper in any cabinet', async ({ page }) => {
    await boot(page)
    for (const cabinet of CABINETS) {
      await page.evaluate((c) => (window as BootedGameWindow).game!.cabinetManager.loadCabinetPreset(c), cabinet)
      const { canvas, flippers, table } = await measure(page)

      expect(canvas.bottom - canvas.top, `${cabinet}: game height`).toBeGreaterThanOrEqual(HEIGHT * 0.85)
      expect(canvas.right - canvas.left, `${cabinet}: game width`).toBeGreaterThanOrEqual(WIDTH - 1)
      expect(contains(canvas, table), `${cabinet}: table in frame ${JSON.stringify(table)}`).toBe(true)
      expect(flippers).toHaveLength(2)
      for (const flipper of flippers) {
        expect(contains(canvas, flipper), `${cabinet}: flipper in frame ${JSON.stringify(flipper)}`).toBe(true)
        for (const selector of BUTTONS) {
          const button = (await page.locator(selector).boundingBox())!
          const box = { left: button.x, top: button.y, right: button.x + button.width, bottom: button.y + button.height }
          // Clear of the edge, where a phone takes the swipe and the button's 8px depth is drawn.
          expect(box.bottom, `${cabinet}: ${selector} on screen`).toBeLessThanOrEqual(HEIGHT - 8)
          expect(overlaps(box, flipper), `${cabinet}: ${selector} over a flipper`).toBe(false)
        }
      }
    }
  })

  test('turning the phone puts the landscape view back, and again the portrait one', async ({ page }) => {
    const cameraHeight = (): Promise<number> =>
      page.evaluate(() => (window as BootedGameWindow).game!.tableCam.position.y)
    await boot(page)
    await expect.poll(cameraHeight).toBeGreaterThan(40)
    // Start goes fullscreen on a phone, and the headless shell refuses to resize a fullscreen window.
    await page.evaluate(async () => {
      if (document.fullscreenElement) await document.exitFullscreen()
    })
    await page.setViewportSize({ width: HEIGHT, height: WIDTH })
    await expect.poll(cameraHeight, { timeout: 30_000 }).toBeLessThan(20)
    await page.setViewportSize({ width: WIDTH, height: HEIGHT })
    await expect.poll(cameraHeight, { timeout: 30_000 }).toBeGreaterThan(40)
  })
})
