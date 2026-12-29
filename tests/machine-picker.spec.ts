import { test, expect, type Page } from '@playwright/test'

/**
 * The machine picker (#658): a new player gets from the start screen to another machine and back
 * with the mouse or the keyboard alone, and the machine's best score is its own.
 */

test.setTimeout(180_000)

async function menuReady(page: Page): Promise<void> {
  await expect(page.locator('#start-btn')).toBeEnabled({ timeout: 90_000 })
}

test('Machines opens Weeks on Fire from the menu, with its own best score', async ({ page }) => {
  await page.goto('/?renderer=webgl2&seed=7')
  await menuReady(page)
  await expect(page.locator('#machine-label')).toHaveText('Machine: Classic Pinball')
  await page.evaluate(() => localStorage.setItem('pachinball.bests', JSON.stringify({ vanilla: 900, 'weeks-on-fire': 4321 })))
  await page.reload()
  await menuReady(page)

  await page.locator('#machines-btn').click()
  const picker = page.getByRole('dialog', { name: 'Machines' })
  // A lazy chunk: the dev server compiles it on first request.
  await expect(picker).toBeVisible({ timeout: 30_000 })
  await expect(picker.locator('.machine-card')).toHaveCount(5)
  const card = picker.locator('[data-machine-id="weeks-on-fire"]')
  await expect(card).toContainText('Best 4,321')
  await card.click()

  await page.waitForURL(/[?&]machine=weeks-on-fire/)
  expect(new URL(page.url()).searchParams.get('seed')).toBeNull()
  expect(new URL(page.url()).searchParams.get('renderer')).toBe('webgl2')
  await menuReady(page)
  await expect(page.locator('#machine-label')).toHaveText('Machine: Weeks on Fire')
  expect(await page.evaluate(() => window.game?.bestScore)).toBe(4321)
})

test('the keyboard drives the list, and Enter on it does not start a game behind it', async ({ page }) => {
  await page.goto('/?renderer=webgl2')
  await menuReady(page)
  await page.locator('#machines-btn').focus()
  await page.keyboard.press('Enter')
  const cards = page.locator('.machine-card')
  await expect(cards.first()).toBeFocused({ timeout: 30_000 })
  await page.keyboard.press('Escape')
  await expect(page.locator('#machine-picker')).toHaveCount(0)
  await expect(page.locator('#machines-btn')).toBeFocused()
  await expect(page.locator('#menu-overlay')).toBeVisible()

  await page.keyboard.press('Enter')
  await expect(cards.first()).toBeFocused({ timeout: 30_000 })
  await page.keyboard.press('ArrowRight')
  await expect(cards.nth(1)).toBeFocused()
  await page.keyboard.press('Enter')
  await page.waitForURL(/[?&]machine=neo/)
  await menuReady(page)
  await expect(page.locator('#machine-label')).toHaveText('Machine: Neo Arcade')
})
