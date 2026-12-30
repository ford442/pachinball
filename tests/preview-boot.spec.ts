import { test, expect } from '@playwright/test'
import { existsSync } from 'node:fs'

// Runs only under playwright.preview.config.ts: boots the built bundle, not the dev server.
// The CI leg sets PREVIEW_EXPECT_ENGINE; locally it follows whether public/wasm exists.
const expectedEngine =
  process.env.PREVIEW_EXPECT_ENGINE ?? (existsSync('public/wasm/PhysicsModule.wasm') ? 'wasm-owner' : 'rapier')

test('production bundle boots cross-origin isolated on the expected physics engine', async ({ page }) => {
  test.setTimeout(120_000)

  await page.goto('/')
  await expect(page.locator('#start-btn')).toBeEnabled({ timeout: 60_000 })

  const state = await page.evaluate(() => ({
    isolated: window.crossOriginIsolated,
    engine: (window as { currentPhysicsEngine?: string }).currentPhysicsEngine,
    renderer: document.getElementById('pachinball-canvas')?.dataset.renderer ?? null,
  }))

  expect(state.isolated).toBe(true)
  expect(state.engine).toBe(expectedEngine)
  // SwiftShader/ANGLE offers no WebGPU adapter, so this is the WebGPU-unsupported -> WebGL2 path.
  expect(state.renderer).toBe('webgl2')
})

test('developer keys do nothing in the production bundle', async ({ page }) => {
  test.setTimeout(180_000)

  await page.goto('/')
  await expect(page.locator('#start-btn')).toBeEnabled({ timeout: 60_000 })
  await page.locator('#start-btn').click()
  await page.waitForFunction(() => window.game?.stateManager.isPlaying(), undefined, { timeout: 60_000 })

  for (const key of ['KeyJ', 'KeyG', 'BracketLeft', 'BracketRight']) await page.keyboard.press(key)

  const run = await page.evaluate(() => ({ score: window.game!.score, unranked: window.game!.runUnranked }))
  expect(run).toEqual({ score: 0, unranked: false })

  // `R` stays a player key, but no tape records it: the run goes off the boards (#670).
  await page.keyboard.press('KeyR')
  await expect.poll(() => page.evaluate(() => window.game!.runUnranked)).toBe(true)
})
