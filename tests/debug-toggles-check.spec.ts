import { test, expect } from '@playwright/test'

test.use({
  launchOptions: { args: ['--no-sandbox', '--disable-setuid-sandbox'] },
})

test('wireframe and physics-debug toggles work', async ({ page }) => {
  // SwiftShader frames hold the main thread for seconds on a loaded runner, and every check() waits on it.
  test.setTimeout(120_000)
  // nopp=1: the toggles do not involve post-processing, and it is about a third of a SwiftShader frame.
  await page.goto('/?renderer=webgl2&nopp=1')
  await page.waitForLoadState('networkidle')

  await expect.poll(async () => page.evaluate(() => !!window.game?.scene), {
    timeout: 60_000, intervals: [200],
  }).toBe(true)

  await page.locator('#settings-btn').click({ force: true })
  await page.waitForTimeout(300)

  // The change handler sets forceWireframe synchronously, so read it once. A poll would only time the
  // next frame: the first wireframe frame can hold the main thread longer than the 5 s poll default.
  await page.locator('#debug-wireframe').check({ force: true })
  expect(await page.evaluate(() => window.game?.scene?.forceWireframe)).toBe(true)

  // Toggle physics debug on, render a few frames
  await page.locator('#debug-physics-draw').check({ force: true })
  // The collider overlay is a lazy chunk (`ensurePhysicsDebugRenderer`) whose mesh appears on a later
  // frame: wait for the mesh, bounded by the test timeout rather than by a guess at the frame time.
  await page.waitForFunction(() =>
    window.game?.scene?.meshes?.some((m) => m.name === 'physicsDebugLines') ?? false)

  // Turn wireframe back off
  await page.locator('#debug-wireframe').uncheck({ force: true })
  expect(await page.evaluate(() => window.game?.scene?.forceWireframe)).toBe(false)
})
