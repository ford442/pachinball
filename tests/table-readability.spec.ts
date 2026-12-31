/**
 * The table stays readable (#672). On MEDIUM, in a large window and a small one:
 * less than 5 % of the upper playfield is clipped to white at idle, and the flippers are gold.
 *
 * Before #672 the clipped share was about a quarter to a third (white bumper shells, no tone mapping).
 */

import { test, expect, type Page } from '@playwright/test'
import type { BootedGameWindow } from './game-test-handle'

const VIEWS: ReadonlyArray<readonly [number, number]> = [
  [1440, 900],
  [700, 500],
]

interface Readability {
  /** Share of the upper playfield's pixels with every channel at 250 or more. */
  clipped: number
  /** Mean colour at the middle of each flipper, 0..255. */
  flippers: Array<[number, number, number]>
}

async function boot(page: Page, width: number, height: number): Promise<void> {
  await page.setViewportSize({ width, height })
  await page.goto('/?renderer=webgl2')
  await page.waitForFunction(() => !!(window as BootedGameWindow).game?.ready, undefined, { timeout: 90_000 })
  await page.evaluate(async () => {
    const game = (window as BootedGameWindow).game!
    game.renderer.applyQualityTier('medium' as Parameters<typeof game.renderer.applyQualityTier>[0])
    await game.startGame()
  })
  await page.waitForFunction(
    () => {
      const report = (window as BootedGameWindow).game!.renderer.getSceneGraphInfo()
      return !report.pending && report.graph !== null && report.graph.executedFrames > 30
    },
    undefined,
    { timeout: 120_000 },
  )
}

/** Read the presented frame at the end of the frame it was drawn in. */
function probe(page: Page): Promise<Readability> {
  return page.evaluate(
    () =>
      new Promise<Readability>((resolve, reject) => {
        const game = (window as BootedGameWindow).game!
        const read = (): void => {
          const source = game.engine.getRenderingCanvas()!
          const copy = document.createElement('canvas')
          copy.width = source.width
          copy.height = source.height
          const context = copy.getContext('2d', { willReadFrequently: true })!
          context.drawImage(source, 0, 0)
          const { data } = context.getImageData(0, 0, copy.width, copy.height)

          const m = game.scene.getTransformMatrix().m
          const project = (x: number, y: number, z: number): [number, number] => {
            const w = x * m[3]! + y * m[7]! + z * m[11]! + m[15]!
            const sx = (x * m[0]! + y * m[4]! + z * m[8]! + m[12]!) / w
            const sy = (x * m[1]! + y * m[5]! + z * m[9]! + m[13]!) / w
            return [((sx + 1) / 2) * copy.width, ((1 - sy) / 2) * copy.height]
          }

          // The upper playfield: the deck from the middle of the table to its far end.
          const quad = [project(-10, 0, 4), project(11.5, 0, 4), project(11.5, 0, 20), project(-10, 0, 20)]
          const inside = (px: number, py: number): boolean => {
            let sign = 0
            for (let i = 0; i < 4; i++) {
              const [ax, ay] = quad[i]!
              const [bx, by] = quad[(i + 1) % 4]!
              const cross = (bx - ax) * (py - ay) - (by - ay) * (px - ax)
              if (cross === 0) continue
              if (sign !== 0 && Math.sign(cross) !== sign) return false
              sign = Math.sign(cross)
            }
            return true
          }
          let total = 0
          let white = 0
          for (let y = 0; y < copy.height; y++) {
            for (let x = 0; x < copy.width; x++) {
              if (!inside(x, y)) continue
              const i = (y * copy.width + x) * 4
              total++
              if (data[i]! >= 250 && data[i + 1]! >= 250 && data[i + 2]! >= 250) white++
            }
          }

          const flippers: Readability['flippers'] = []
          for (const { mesh } of game.gameObjects.getAllFlippers().values()) {
            // The flipper is a node; its longest mesh is the paddle.
            const paddle = mesh
              .getChildMeshes()
              .map((child) => child.getBoundingInfo().boundingBox)
              .sort((a, b) => b.extendSizeWorld.length() - a.extendSizeWorld.length())[0]
            const centre = paddle?.centerWorld ?? mesh.getAbsolutePosition()
            const [cx, cy] = project(centre.x, centre.y, centre.z)
            const sum: [number, number, number] = [0, 0, 0]
            let count = 0
            for (let dy = -2; dy <= 2; dy++) {
              for (let dx = -2; dx <= 2; dx++) {
                const i = ((Math.round(cy) + dy) * copy.width + Math.round(cx) + dx) * 4
                sum[0] += data[i]!
                sum[1] += data[i + 1]!
                sum[2] += data[i + 2]!
                count++
              }
            }
            flippers.push([sum[0] / count, sum[1] / count, sum[2] / count])
          }
          resolve({ clipped: total > 0 ? white / total : 1, flippers })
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

/** Gold: red highest, green well up, little blue. Salmon and white both fail on blue. */
function isGold([r, g, b]: [number, number, number]): boolean {
  return r > 170 && g > 0.6 * r && g < 0.95 * r && b < 0.35 * r
}

test.describe('Table readability', () => {
  test.describe.configure({ mode: 'serial' })
  test.setTimeout(240_000)

  for (const [width, height] of VIEWS) {
    test(`under 5 % of the upper playfield is white and the flippers are gold at ${width}x${height}`, async ({ page }) => {
      await boot(page, width, height)
      const result = await probe(page)
      expect(result.clipped).toBeLessThan(0.05)
      expect(result.flippers).toHaveLength(2)
      for (const flipper of result.flippers) {
        expect(isGold(flipper), `flipper colour ${flipper.map(Math.round).join(', ')}`).toBe(true)
      }
    })
  }
})
