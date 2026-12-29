import { test, expect } from '@playwright/test'
import { WEEKS_ON_FIRE_URL, bootAndPlayWeeksOnFire, collectMachineErrors } from './weeks-on-fire'

// Runs only under playwright.preview.config.ts (#503 A1). After one online visit the service
// worker must hold every chunk the boot needs: an offline reload has to reach `window.game`.
// A boot chunk that is modulepreloaded but `globIgnores`d from the precache fails here at module
// load; scripts/check-bundle-size.mjs catches the same thing statically (preloaded ⊆ precached).
test.use({ serviceWorkers: 'allow' })

test('the PWA boots offline after one visit', async ({ page, context }) => {
  test.setTimeout(180_000)

  await page.goto('/')
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
  await page.waitForFunction(() => Boolean(window.game), null, { timeout: 120_000 })
  // Rapier is the degrade path and deliberately not precached (#412): without the C++ bundle
  // (CI's wasm=false leg, or a local build without Emscripten) there is no offline boot to test.
  const engine = await page.evaluate(() => (window as unknown as { currentPhysicsEngine?: string }).currentPhysicsEngine)
  test.skip(engine === 'rapier' || process.env.PREVIEW_EXPECT_ENGINE === 'rapier', 'no C++ physics bundle in this build')
  // clientsClaim takes the page on first install; make sure it controls it before going offline.
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 30_000 })

  // Leave the online page before listening: a plain reload aborts whatever it was still importing
  // (net::ERR_ABORTED on a lazy shader chunk), which says nothing about the precache.
  await page.goto('about:blank')
  await context.setOffline(true)
  const failed: string[] = []
  page.on('requestfailed', (request) => {
    if (request.url().startsWith('http://localhost')) failed.push(request.url())
  })
  await page.goto('/')
  await page.waitForFunction(() => Boolean(window.game), null, { timeout: 120_000 })

  const jsFailures = failed.filter((url) => /\.(js|wasm)(\?|$)/.test(url))
  expect(jsFailures, `boot assets missing from the precache: ${jsFailures.join(', ')}`).toEqual([])
})

// The precache holds the machine descriptors too (machines/**/*.json, #518).
test('?machine=weeks-on-fire loads offline after one online visit', async ({ page, context }) => {
  // Same reason as above: Rapier is not precached, so without the C++ bundle there is no offline boot.
  test.skip(process.env.PREVIEW_EXPECT_ENGINE === 'rapier', 'no C++ physics bundle in this build')
  test.setTimeout(180_000)
  await page.goto(WEEKS_ON_FIRE_URL)
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
  // Let the install finish precaching, and make the page controlled.
  await page.reload()
  await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null), { timeout: 60_000 }).toBe(true)
  const precached = await page.evaluate(async () => {
    const names = await caches.keys()
    for (const name of names) {
      const cache = await caches.open(name)
      for (const req of await cache.keys()) if (req.url.includes('/machines/weeks-on-fire.json')) return true
    }
    return false
  })
  expect(precached).toBe(true)

  await context.setOffline(true)
  const errors = collectMachineErrors(page)
  await page.reload()
  await bootAndPlayWeeksOnFire(page)
  // Offline, only arcade / network chatter may fail; the machine itself must not.
  expect(errors.filter((e) => /machine/i.test(e))).toEqual([])
})
