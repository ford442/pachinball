import { test, expect } from '@playwright/test'

// No `test.use({ launchOptions })` here: it REPLACES the config's args (it does not merge), which
// left this spec on a different GL flag set from the rest of the suite.

// Neither toggle depends on resolution, and every step below waits on SwiftShader frames.
test.use({ viewport: { width: 640, height: 360 } })

test('wireframe and physics-debug toggles work', async ({ page }) => {
  // Each check() waits for a frame, and a loaded CI runner has taken 20 s per click.
  test.setTimeout(240_000)
  // A frame system that throws is quarantined, and a quarantined render system is a frozen screen.
  const faults: string[] = []
  page.on('console', (message) => {
    if (message.type() === 'error' && message.text().includes('[Game] frame system')) faults.push(message.text())
  })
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

  // The overlay replaces its geometry every 250 ms. That must keep drawing once the active-mesh
  // list is frozen again, which is where the menu scene settles.
  await page.waitForFunction(() =>
    (window.game?.scene as unknown as { _activeMeshesFrozen?: boolean })?._activeMeshesFrozen === true)
  const frozenAt = await page.evaluate(() => window.game!.scene!.getFrameId())
  await expect
    .poll(async () => faults.length > 0 || (await page.evaluate(() => window.game!.scene!.getFrameId())) > frozenAt + 3, {
      timeout: 60_000,
    })
    .toBe(true)
  expect(faults).toEqual([])
})
