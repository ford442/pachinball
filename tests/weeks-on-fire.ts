import { expect, type Page } from '@playwright/test'

/** Shared by weeks-on-fire-machine.spec.ts (dev server) and offline-boot.spec.ts (built bundle, service worker). */
export const WEEKS_ON_FIRE_URL = '/?machine=weeks-on-fire&renderer=webgl2'

export function collectMachineErrors(page: Page): string[] {
  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))
  page.on('console', (msg) => {
    const text = msg.text()
    // Chromium's generic resource-failure log carries no URL; failed responses are checked below.
    if (msg.type() === 'error' && text.startsWith('Failed to load resource')) return
    if (msg.type() === 'error' || (msg.type() === 'warning' && /machine/i.test(text))) errors.push(text)
  })
  page.on('response', (res) => {
    if (res.status() >= 400 && /\/machines\//.test(res.url())) errors.push(`HTTP ${res.status()} ${res.url()}`)
  })
  return errors
}

export async function bootAndPlayWeeksOnFire(page: Page): Promise<void> {
  await expect(page.locator('#start-btn')).toBeVisible({ timeout: 30_000 })
  await expect.poll(() => page.evaluate(() => !!window.game?.stateManager), { timeout: 60_000 }).toBe(true)
  const machine = await page.evaluate(() => {
    const g = window.game
    return { id: g?.machine?.id ?? null, cabinet: g?.cabinetManager?.getCurrentType() ?? null }
  })
  expect(machine).toEqual({ id: 'weeks-on-fire', cabinet: 'classic' })
  await page.locator('#start-btn').click()
  await expect
    .poll(() => page.evaluate(() => window.game?.stateManager?.isPlaying() ?? false), { timeout: 30_000 })
    .toBe(true)
}
