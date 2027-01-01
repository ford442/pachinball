/**
 * Rebinding (#659): from Settings and Pause, by keyboard and by gamepad alone; it survives a reload,
 * drives the table, and the screen has no serious axe violations.
 */
import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import type { BootedGameWindow } from './game-test-handle'
import { pinUsLayout } from './helpers/keyboard-layout'

type Win = BootedGameWindow

async function boot(page: Page): Promise<void> {
  await pinUsLayout(page)
  await page.goto('/?renderer=webgl2&noopt=1')
  await page.waitForFunction(() => !!(window as Win).game?.ready, undefined, { timeout: 120_000 })
  await expect(page.locator('#start-btn')).toBeEnabled({ timeout: 60_000 })
}

const row = (page: Page, action: string) => page.locator(`#controls-screen [data-action="${action}"]`)

async function expectNoSeriousViolations(page: Page, include: string): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).include(include).analyze()
  expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual([])
}

/** A fake standard-mapping pad the page can press. */
async function installPad(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const buttons = Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 }))
    const pad = { index: 0, id: 'test pad', connected: true, mapping: 'standard', timestamp: 0, axes: [0, 0, 0, 0], buttons, vibrationActuator: null }
    navigator.getGamepads = () => [pad as unknown as Gamepad]
    Object.assign(window, { testPad: pad })
  })
}

/** Hold button `i` for a few frames, then release it for a few. */
async function tap(page: Page, i: number): Promise<void> {
  for (const pressed of [true, false]) {
    await page.evaluate(async ([index, down]) => {
      (window as unknown as { testPad: { buttons: Array<{ pressed: boolean }> } }).testPad.buttons[index as number]!.pressed = down as boolean
      for (let f = 0; f < 3; f++) await new Promise((resolve) => requestAnimationFrame(resolve))
    }, [i, pressed] as const)
  }
}

test('rebind from Settings by keyboard: conflict warning, reload, reset', async ({ page }) => {
  test.setTimeout(180_000)
  await boot(page)
  await page.locator('#settings-btn').click()
  await page.locator('#settings-overlay [data-open-controls]').click()
  await expect(page.locator('#controls-screen')).toBeVisible()
  await expectNoSeriousViolations(page, '#controls-screen')

  // Remove A from the left flipper, then bind Q by keyboard alone.
  await row(page, 'flipperLeft').getByRole('button', { name: 'A, remove from Left flipper' }).press('Enter')
  await row(page, 'flipperLeft').getByRole('button', { name: 'Add a key for Left flipper' }).press('Enter')
  await page.keyboard.press('KeyQ')
  await expect(row(page, 'flipperLeft')).toContainText('Q ×')
  await expect(page.locator('#controls-hint')).toContainText('1/0, ←/→, Q/D: Flippers')

  // A key already in use is bound, with a warning on both rows.
  await row(page, 'nudgeUp').getByRole('button', { name: 'Add a key for Nudge up' }).press('Enter')
  await page.keyboard.press('KeyQ')
  await expect(row(page, 'nudgeUp')).toContainText('Q is also Left flipper.')
  await expect(row(page, 'flipperLeft')).toContainText('Q is also Nudge up.')

  await page.keyboard.press('Escape')
  await expect(page.locator('#controls-screen')).toHaveCount(0)

  await page.reload()
  await expect(page.locator('#controls-hint')).toContainText('Q/D: Flippers', { timeout: 60_000 })

  await expect(page.locator('#start-btn')).toBeEnabled({ timeout: 120_000 })
  await page.locator('#settings-btn').click()
  await page.locator('#settings-overlay [data-open-controls]').click()
  await page.getByRole('button', { name: 'Reset to defaults' }).click()
  await expect(page.locator('#controls-hint')).toContainText('1/0, ←/→, A/D: Flippers')
})

test('a rebound key drives the flipper, and Controls opens from Pause', async ({ page }) => {
  test.setTimeout(180_000)
  await page.addInitScript(() => {
    localStorage.setItem('pachinball.keybindings', JSON.stringify({ flipperLeft: ['KeyQ'] }))
  })
  await boot(page)
  await page.locator('#start-btn').click()
  await page.waitForFunction(() => (window as Win).game?.stateManager.isPlaying(), undefined, { timeout: 60_000 })

  await page.keyboard.down('KeyQ')
  await page.waitForFunction(() => (window as Win).game!.inputManager!.getLastProcessedFrame().flipperLeft === true)
  await page.keyboard.up('KeyQ')

  await page.keyboard.press('KeyP')
  await page.locator('#pause-menu-panel [data-open-controls]').click()
  await expect(page.locator('#controls-screen')).toBeVisible()
  // Escape closes the screen only; the game stays paused.
  await page.keyboard.press('Escape')
  await expect(page.locator('#controls-screen')).toHaveCount(0)
  expect(await page.evaluate(() => (window as Win).game!.stateManager.isPaused())).toBe(true)
})

test('rebind with a gamepad alone', async ({ page }) => {
  test.setTimeout(180_000)
  await installPad(page)
  await boot(page)
  // The pad drives DOM menus through some hundreds of frames, and drawing the table takes most of
  // each one in SwiftShader: enough to run a CI runner out of the time limit.
  await page.evaluate(() => { (window as Win).game!.scene.render = () => {} })

  // d-pad down to Settings, A; then down to the Controls button, A.
  const focusedId = () => page.evaluate(() => document.activeElement?.id || document.activeElement?.textContent?.trim())
  await tap(page, 13)
  for (let i = 0; i < 30 && (await focusedId()) !== 'settings-btn'; i++) await tap(page, 13)
  await tap(page, 0)
  await expect(page.locator('#settings-overlay')).toBeVisible()
  await tap(page, 13)
  for (let i = 0; i < 40 && (await focusedId()) !== 'Change keys and buttons'; i++) await tap(page, 13)
  await tap(page, 0)
  await expect(page.locator('#controls-screen')).toBeVisible()

  const focusedLabel = () => page.evaluate(() => document.activeElement?.getAttribute('aria-label'))
  for (let i = 0; i < 40 && (await focusedLabel()) !== 'Add a button for Nudge left'; i++) await tap(page, 13)
  await tap(page, 0)
  await expect(page.locator('#controls-screen [role="status"]')).toContainText('Press a gamepad button for Nudge left')
  await tap(page, 10) // L3
  await expect(row(page, 'nudgeLeft')).toContainText('L3 ×')

  // B closes the screen, B again the settings.
  await tap(page, 1)
  await expect(page.locator('#controls-screen')).toHaveCount(0)
  await tap(page, 1)
  await expect(page.locator('#settings-overlay')).toBeHidden()
  expect(await page.evaluate(() => (window as Win).game!.stateManager.isPlaying())).toBe(false)
})

test('without a layout map, keys are named as on a US keyboard and marked as positions', async ({ page }) => {
  test.setTimeout(180_000)
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'keyboard', { configurable: true, value: undefined })
  })
  await page.goto('/?renderer=webgl2&noopt=1')
  await page.waitForFunction(() => !!(window as Win).game?.ready, undefined, { timeout: 120_000 })
  await expect(page.locator('#hint-flip')).toHaveText('1 / 0, ← / →, A / D to Flip')
  await expect(page.locator('#controls-hint')).not.toContainText(/Key[A-Z]|Slash/)

  await page.locator('#settings-btn').click()
  await page.locator('#settings-overlay [data-open-controls]').click()
  const screen = page.locator('#controls-screen')
  await expect(screen.getByRole('button', { name: 'A key position, remove from Left flipper' })).toHaveText('A ×')
  await expect(screen.locator('.controls-positions')).toBeVisible()
  // The digit row reads the same everywhere.
  await expect(screen.getByRole('button', { name: '1, remove from Left flipper' })).not.toHaveClass(/controls-position/)
  await expectNoSeriousViolations(page, '#controls-screen')
})
