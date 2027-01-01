/**
 * Party mode: a 2-player match from setup to winner on desktop and on a phone, by keyboard, touch
 * and gamepad alone. Both turns start from the same seed and the same frame-0 world, the profile is
 * the same after the match as before it, and no screen has a serious axe violation.
 */
import AxeBuilder from '@axe-core/playwright'
import { devices, expect, test, type Page } from '@playwright/test'
import type { BootedGameWindow } from './game-test-handle'

type Win = BootedGameWindow & {
  turnStarts?: Array<{ seed: number; snapshot: string | undefined; staticHash: string | null | undefined; stateHash: string | null }>
}

// GameState, mirrored: specs import types only.
const MENU = 0
const PAUSED = 1
const PLAYING = 2

const screen = (page: Page) => page.locator('#party-screen')
const heading = (page: Page) => page.locator('#party-title')

/** A profile with numbers in it, so "unchanged" means something. */
const PROFILE: Record<string, string> = {
  'pachinball.bests': JSON.stringify({ classic: 7 }),
  'pachinball.scoring-breakdown': JSON.stringify({
    bumpers: 11, specialObstacles: 0, goldBalls: 0, comboBonus: 0, timeGoalBonus: 0, premiumBonus: 0, other: 0,
  }),
}

async function boot(page: Page): Promise<void> {
  await page.addInitScript((profile) => {
    if (sessionStorage.getItem('party-spec-seeded')) return
    sessionStorage.setItem('party-spec-seeded', '1')
    for (const [key, value] of Object.entries(profile)) localStorage.setItem(key, value)
  }, PROFILE)
  await page.goto('/?renderer=webgl2&noopt=1')
  await page.waitForFunction(() => !!(window as Win).game?.ready, undefined, { timeout: 120_000 })
  await expect(page.locator('#start-btn')).toBeEnabled({ timeout: 60_000 })
  // The live UI takes the fixed-step hook when its chunk lands: wrap it after that.
  await page.waitForFunction(() => !!(window as Win).game!.afterFixedStep, undefined, { timeout: 60_000 })
  await page.evaluate(() => {
    const w = window as Win
    const game = w.game!
    const next = game.afterFixedStep!
    w.turnStarts = []
    game.afterFixedStep = () => {
      next()
      const tape = game.replayRecorder
      if (!tape.isRecording() || tape.getFrameCount() !== 1) return
      const head = tape.getMetadata()!
      const hash = game.physics.getWasmEngine?.()?.getStateHash?.()
      w.turnStarts!.push({
        seed: head.seed,
        snapshot: head.initialSnapshot,
        staticHash: head.staticHash,
        stateHash: typeof hash === 'string' ? hash : null,
      })
    }
  })
}

/** Everything the profile store keeps, as stored. */
function profile(page: Page): Promise<Record<string, string | null>> {
  return page.evaluate(() => Object.fromEntries([
    'pachinball.settings', 'pachinball.keybindings', 'pachinball.campaign.rewards.v1', 'pachinball_adventure_progress',
    'pachinball.scoring-breakdown', 'pachinball.bests', 'pachinball.achievements', 'pachinball.profile.meta',
  ].map((key) => [key, localStorage.getItem(key)])))
}

const gameState = (page: Page) => page.evaluate(() => (window as Win).game!.stateManager.getState() as number)

async function waitForState(page: Page, state: number): Promise<void> {
  await expect.poll(() => gameState(page), { timeout: 60_000 }).toBe(state)
}

/** Wait for the turn to be live and a few steps old. */
async function turnRunning(page: Page): Promise<void> {
  await waitForState(page, PLAYING)
  await page.waitForFunction(() => (window as Win).game!.replayRecorder.getFrameCount() > 20, undefined, { timeout: 60_000 })
}

/** Lose the last ball with `score` on the board. */
async function drain(page: Page, score: number): Promise<void> {
  await page.evaluate((points) => {
    const game = (window as Win).game!
    const ball = game.ballManager.getBallBody()
    if (!ball) throw new Error('no ball to drain')
    game.score = points
    game.lives = 1
    game.ballManager.ballSaveSystem?.expire()
    game.physicsController.scoringBridge.handleBallLoss(ball)
  }, score)
}

async function expectAccessible(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).include('#party-screen').analyze()
  expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual([])
}

/**
 * Keep the next party screen unarmed until the returned release: a software-rendered frame can
 * outlast the 800 ms hold, so pressing "during" it by wall clock would race.
 */
async function holdArm(page: Page): Promise<() => Promise<void>> {
  await page.evaluate(() => {
    const real = window.setTimeout.bind(window)
    const original = window.setTimeout
    window.setTimeout = ((fn: () => void, ms?: number) => {
      if (ms !== 800) return real(fn, ms)
      window.setTimeout = original
      Object.assign(window, { releaseArm: fn })
      return 0
    }) as typeof window.setTimeout
  })
  return () => page.evaluate(() => (window as unknown as { releaseArm(): void }).releaseArm())
}

/** Both turns began from one seed and one world. */
async function expectIdenticalStarts(page: Page): Promise<void> {
  const starts = await page.evaluate(() => (window as Win).turnStarts!)
  expect(starts).toHaveLength(2)
  const [first, second] = starts as [NonNullable<Win['turnStarts']>[number], NonNullable<Win['turnStarts']>[number]]
  expect(second.seed).toBe(first.seed)
  expect(second.staticHash).toBe(first.staticHash)
  expect(first.snapshot, 'the C++ owner fingerprints frame 0').toBeTruthy()
  expect(second.snapshot).toBe(first.snapshot)
  expect(first.stateHash).toBeTruthy()
  expect(second.stateHash).toBe(first.stateHash)
}

test('a 2-player match by keyboard: same start for both, winner, rematch, nothing saved', async ({ page }) => {
  test.setTimeout(300_000)
  await boot(page)
  const before = await profile(page)

  await page.locator('#start-screen [data-open-party]').press('Enter')
  await expect(heading(page)).toHaveText('Party match')
  await expectAccessible(page)
  await page.locator('#party-screen input[name="player-1"]').fill('Ada')
  await page.locator('#party-screen input[name="player-2"]').fill('Sam')
  // Typing a name reached no game key; Enter submits.
  expect(await gameState(page)).toBe(MENU)
  const arm = await holdArm(page)
  await page.keyboard.press('Enter')

  // ---- Hand-over: held for a moment, then a deliberate press
  await expect(heading(page)).toHaveText('Pass to Ada')
  const playAda = page.getByRole('button', { name: 'Start Ada’s turn' })
  await expect(playAda).toBeDisabled()
  await page.keyboard.press('Enter')
  await page.keyboard.press('Space')
  expect(await gameState(page)).toBe(MENU)
  await expect(playAda).toBeDisabled()
  await arm()
  await expect(playAda).toBeFocused()
  await expectAccessible(page)
  await page.keyboard.press('Enter')

  // ---- Turn 1: disturb the world (launch, flippers, try to reset and switch maps)
  await turnRunning(page)
  await expect(page.locator('#party-hud')).toHaveText('Ada · set the score')
  await expect(page.locator('#best')).toBeHidden()
  const map = await page.evaluate(() => (window as Win).game!.mapManager.getCurrentMap())
  for (const key of ['KeyR', 'KeyM', 'Digit3', 'KeyH', 'KeyL']) await page.keyboard.press(key)
  expect(await page.evaluate(() => (window as Win).game!.mapManager.getCurrentMap())).toBe(map)
  expect(await page.evaluate(() => (window as Win).game!.runUnranked)).toBe(false)
  await page.keyboard.down('Space')
  await page.waitForTimeout(600)
  await page.keyboard.up('Space')
  await page.keyboard.down('KeyA')
  await page.waitForTimeout(1500)
  // The flipper is still held when the turn ends.
  await drain(page, 48_200)

  await expect(heading(page)).toHaveText('Pass to Sam')
  await expect(screen(page)).toContainText('to beat')
  await page.keyboard.up('KeyA')
  await expect(page.locator('#game-over-screen')).toBeHidden()
  await expectAccessible(page)
  const target = await page.evaluate(() => (window as Win).game!.score)
  expect(target).toBeGreaterThanOrEqual(48_200)
  await expect(page.locator('.party-target')).toHaveText(`${target.toLocaleString('en-US')} to beat`)
  expect(await page.evaluate(() => (window as Win).game!.display!.callout)).toBe(`SAM – ${target.toLocaleString('en-US')} TO BEAT`)
  // And it is on camera, not only set: between turns the view takes in the backbox.
  await expect.poll(() => page.evaluate(() => {
    const scene = (window as Win).game!.scene
    return scene.activeCamera!.isInFrustum(scene.getMeshByName('backboxComposite')!)
  })).toBe(true)

  // ---- Turn 2: passing the target changes the lead
  await page.getByRole('button', { name: 'Start Sam’s turn' }).press('Enter')
  await turnRunning(page)
  await expect(page.locator('#party-hud')).toHaveText(`Sam · ${target.toLocaleString('en-US')} to beat`)
  await page.evaluate((points) => { (window as Win).game!.score = points }, target + 100)
  await expect(page.locator('#party-hud')).toHaveText('Sam · new leader!')

  // Leaving asks first; staying goes back to the paused turn.
  await page.keyboard.press('KeyP')
  await waitForState(page, PAUSED)
  await page.getByRole('button', { name: 'Leave Match' }).press('Enter')
  await expect(heading(page)).toHaveText('Leave the match?')
  await expectAccessible(page)
  await page.keyboard.press('Escape')
  await expect(screen(page)).toHaveCount(0)
  expect(await gameState(page)).toBe(PAUSED)
  await page.keyboard.press('KeyP')
  await waitForState(page, PLAYING)
  await drain(page, target + 100)

  // ---- Winner
  await expect(heading(page)).toHaveText('Sam wins!')
  await expectIdenticalStarts(page)
  await expectAccessible(page)
  await expect(page.getByRole('button', { name: 'Rematch' })).toBeFocused()

  // ---- Rematch: the order turns round and the luck is new
  await page.keyboard.press('Enter')
  await expect(heading(page)).toHaveText('Pass to Sam')
  await expect(page.getByRole('button', { name: 'Start Sam’s turn' })).toBeEnabled()
  await page.keyboard.press('Enter')
  await turnRunning(page)
  const seeds = await page.evaluate(() => (window as Win).turnStarts!.map((s) => s.seed))
  expect(seeds[2]).not.toBe(seeds[0])

  // ---- Leave mid-turn
  await page.keyboard.press('KeyP')
  await waitForState(page, PAUSED)
  await page.getByRole('button', { name: 'Leave Match' }).press('Enter')
  await page.getByRole('button', { name: 'Leave match', exact: true }).press('Enter')
  await waitForState(page, MENU)
  await expect(screen(page)).toHaveCount(0)
  await expect(page.locator('#party-hud')).toHaveCount(0)

  expect(await profile(page)).toEqual(before)
  // Single-player start is one press, as before, and plays ranked on its own seed.
  await page.locator('#start-btn').click()
  await turnRunning(page)
  await expect(screen(page)).toHaveCount(0)
})

test('a 2-player match on a phone, by touch alone', async ({ browser, baseURL }) => {
  test.setTimeout(300_000)
  const context = await browser.newContext({ ...devices['Pixel 7'], baseURL })
  const page = await context.newPage()
  await boot(page)
  const before = await profile(page)

  await page.locator('#start-screen [data-open-party]').tap()
  await expect(heading(page)).toHaveText('Party match')
  await expectAccessible(page)
  await page.getByRole('button', { name: 'Start match' }).tap()

  for (const [seat, score] of [[1, 5000], [2, 2000]] as const) {
    await expect(heading(page)).toHaveText(`Pass to Player ${seat}`)
    await expectAccessible(page)
    await page.getByRole('button', { name: `Start Player ${seat}’s turn` }).tap()
    await turnRunning(page)
    // The hud line is on screen.
    await expect(page.locator('#party-hud')).toBeInViewport()
    await drain(page, score)
  }

  await expect(heading(page)).toHaveText('Player 1 wins!')
  await expectIdenticalStarts(page)
  await expectAccessible(page)
  await page.getByRole('button', { name: 'Done' }).tap()
  await waitForState(page, MENU)
  await expect(screen(page)).toHaveCount(0)
  expect(await profile(page)).toEqual(before)
  await context.close()
})

/** A fake standard-mapping pad the page can press. */
async function installPad(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const buttons = Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 }))
    const pad = { index: 0, id: 'test pad', connected: true, mapping: 'standard', timestamp: 0, axes: [0, 0, 0, 0], buttons, vibrationActuator: null }
    navigator.getGamepads = () => [pad as unknown as Gamepad]
    Object.assign(window, { testPad: pad })
  })
}

async function setPad(page: Page, button: number, pressed: boolean): Promise<void> {
  await page.evaluate(async ([index, down]) => {
    (window as unknown as { testPad: { buttons: Array<{ pressed: boolean }> } }).testPad.buttons[index as number]!.pressed = down as boolean
    for (let f = 0; f < 3; f++) await new Promise((resolve) => requestAnimationFrame(resolve))
  }, [button, pressed] as const)
}

async function tapPad(page: Page, button: number): Promise<void> {
  await setPad(page, button, true)
  await setPad(page, button, false)
}

const PAD_A = 0
const PAD_B = 1
const PAD_DOWN = 13

test('every party screen works by gamepad alone', async ({ page }) => {
  test.setTimeout(300_000)
  await installPad(page)
  await boot(page)
  // The start menu: walk to "Party match" and press A.
  const party = page.locator('#start-screen [data-open-party]')
  for (let i = 0; i < 20 && !(await party.evaluate((el) => el === document.activeElement)); i++) await tapPad(page, PAD_DOWN)
  await expect(party).toBeFocused()
  await tapPad(page, PAD_A)
  await expect(page.getByRole('button', { name: 'Start match' })).toBeFocused()
  await tapPad(page, PAD_A)

  for (const [seat, score] of [[1, 1500], [2, 9000]] as const) {
    await expect(heading(page)).toHaveText(`Pass to Player ${seat}`)
    const play = page.getByRole('button', { name: `Start Player ${seat}’s turn` })
    await expect(play).toBeFocused()
    if (seat === 2) {
      // B asks before leaving; B again stays.
      await tapPad(page, PAD_B)
      await expect(heading(page)).toHaveText('Leave the match?')
      await expect(page.getByRole('button', { name: 'Keep playing' })).toBeFocused()
      await tapPad(page, PAD_B)
      await expect(play).toBeFocused()
    }
    await tapPad(page, PAD_A)
    await turnRunning(page)
    await drain(page, score)
  }

  await expect(heading(page)).toHaveText('Player 2 wins!')
  await expect(page.getByRole('button', { name: 'Rematch' })).toBeFocused()
  await tapPad(page, PAD_DOWN)
  await expect(page.getByRole('button', { name: 'Done' })).toBeFocused()
  await tapPad(page, PAD_A)
  await waitForState(page, MENU)
  await expect(screen(page)).toHaveCount(0)
})

test('party mode is not offered with Campaign selected', async ({ page }) => {
  test.setTimeout(180_000)
  await boot(page)
  const party = page.locator('#start-screen [data-open-party]')
  await page.locator('#cascade-mode').selectOption('campaign')
  await expect(party).toBeHidden()
  await page.locator('#cascade-mode').selectOption('vanilla')
  await expect(party).toBeVisible()
  // Cancel leaves nothing behind.
  await party.click()
  await page.keyboard.press('Escape')
  await expect(screen(page)).toHaveCount(0)
  expect(await gameState(page)).toBe(MENU)
})

test('disposing the Game mid-match leaves no party listeners, screen or styles', async ({ page }) => {
  test.setTimeout(180_000)
  await boot(page)
  const cdp = await page.context().newCDPSession(page)
  const documentListeners = async () => {
    const { result } = await cdp.send('Runtime.evaluate', { expression: 'document' })
    const { listeners } = await cdp.send('DOMDebugger.getEventListeners', { objectId: result.objectId! })
    return listeners.map((l) => l.type).filter((type) => type === 'keydown' || type === 'click')
  }

  await page.locator('#start-screen [data-open-party]').click()
  await page.getByRole('button', { name: 'Start match' }).click()
  await expect(heading(page)).toHaveText('Pass to Player 1')
  expect(await documentListeners()).toContain('keydown')

  await page.evaluate(() => (window as Win).game!.dispose())
  expect(await documentListeners()).toEqual([])
  await expect(screen(page)).toHaveCount(0)
  expect(await page.evaluate(() => document.body.classList.contains('party-active'))).toBe(false)
})
