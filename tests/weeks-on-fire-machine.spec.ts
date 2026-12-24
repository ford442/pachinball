import { test, expect } from '@playwright/test'
import { WEEKS_ON_FIRE_URL, bootAndPlayWeeksOnFire, collectMachineErrors } from './weeks-on-fire'

/**
 * Weeks on Fire (#518), the first data-only machine: `/?machine=weeks-on-fire`
 * boots the classic cabinet and plays.
 *
 * Its offline half (served from the service worker's precache) is in offline-boot.spec.ts: the dev
 * server this spec runs on registers no service worker on purpose (vite.config.ts `devOptions`), so
 * `navigator.serviceWorker.ready` never resolves here. It needs the built dist/.
 */
test('?machine=weeks-on-fire boots the classic cabinet and plays', async ({ page }) => {
  test.setTimeout(120_000)
  const errors = collectMachineErrors(page)
  await page.goto(WEEKS_ON_FIRE_URL)
  await bootAndPlayWeeksOnFire(page)
  expect(errors).toEqual([])
})
