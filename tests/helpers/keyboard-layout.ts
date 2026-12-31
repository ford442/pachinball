import type { Page } from '@playwright/test'

/**
 * Pin a US layout map, for specs that assert key names. Without a map `keyLabel` shows the raw code
 * (`KeyA`), and whether headless Chromium returns one depends on the machine: CI's does not.
 */
export async function pinUsLayout(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const map = new Map([...'abcdefghijklmnopqrstuvwxyz'].map((c) => [`Key${c.toUpperCase()}`, c]))
    map.set('Slash', '/')
    Object.defineProperty(navigator, 'keyboard', { configurable: true, value: { getLayoutMap: async () => map } })
  })
}
