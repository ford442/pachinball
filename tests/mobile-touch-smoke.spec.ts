import { test, expect } from '@playwright/test'

/**
 * Mobile touch smoke — Pixel 7–class viewport (#300).
 *
 * Device emulation (Pixel 7, hasTouch, isMobile) comes from the `mobile-chrome`
 * project in playwright.config.ts, which also owns the testMatch that routes this
 * spec. It must NOT be re-declared with an in-file `test.use()`: options like
 * isMobile/hasTouch force a new worker, which Playwright rejects inside a
 * `describe` group and which fails the whole run at collection time.
 *
 * The dev server is booted by the config's `webServer` block.
 */
test.describe('Mobile touch smoke', () => {
  test('touch controls visible in portrait and landscape; reduced-motion starts', async ({
    page,
  }) => {
    test.setTimeout(90_000)

    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.goto('/?renderer=webgl2')

    const startBtn = page.locator('#start-btn')
    await expect(startBtn).toBeVisible({ timeout: 60_000 })
    await startBtn.click()

    // Wait for scene init
    await page.waitForTimeout(1500)

    const touchRoot = page.locator('#touch-controls')
    const left = page.locator('#touch-left')
    const right = page.locator('#touch-right')
    const plunger = page.locator('#touch-plunger')
    const nudge = page.locator('#touch-nudge')

    await expect(touchRoot).toBeVisible()
    await expect(left).toBeVisible()
    await expect(right).toBeVisible()
    await expect(plunger).toBeVisible()
    await expect(nudge).toBeVisible()

    // Portrait: buttons should not share the same center (non-overlapping layout)
    const portraitBoxes = await Promise.all([
      left.boundingBox(),
      right.boundingBox(),
      plunger.boundingBox(),
    ])
    expect(portraitBoxes.every(Boolean)).toBe(true)
    const [l, r, p] = portraitBoxes as NonNullable<(typeof portraitBoxes)[0]>[]
    expect(l.x + l.width).toBeLessThan(r.x)
    expect(p.y).toBeGreaterThan(Math.min(l.y, r.y) - 20)

    // Landscape stress (Pixel 7 landscape). START goes fullscreen on mobile, and Chromium refuses to
    // resize a fullscreen window, so leave it first.
    await page.evaluate(async () => {
      if (document.fullscreenElement) await document.exitFullscreen()
    })
    await page.setViewportSize({ width: 915, height: 412 })
    await page.waitForTimeout(300)

    await expect(touchRoot).toBeVisible()
    await expect(left).toBeVisible()
    await expect(right).toBeVisible()
    await expect(plunger).toBeVisible()

    const landscapeBoxes = await Promise.all([
      left.boundingBox(),
      right.boundingBox(),
      plunger.boundingBox(),
    ])
    expect(landscapeBoxes.every(Boolean)).toBe(true)
    const [ll, rr] = landscapeBoxes as NonNullable<(typeof landscapeBoxes)[0]>[]
    expect(ll.x + ll.width).toBeLessThan(rr.x)

    // Game object should exist after start (reduced-motion path)
    const hasGame = await page.evaluate(() => Boolean(window.game))
    expect(hasGame).toBe(true)
  })
})
