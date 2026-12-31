import { expect, test, type Page } from '@playwright/test'
import type { BootedGameWindow } from './game-test-handle'
import { DRAWN, presentedMean } from './helpers/presented-frame'

/**
 * #671: one ladder steps the picture down and back up. The controller's judgement is unit-tested
 * (graphics-governor.test.ts); a software rasteriser cannot prove timing, so this walks the ladder by
 * hand and checks what is drawn at every step, on the frozen scene a player sits in.
 */

/** `GameRenderer.quality` is private; the walk is the one thing a spec needs from it. */
type QualityProbe = { quality: { step(direction: 'down' | 'up'): boolean } | null }

const settled = (page: Page): Promise<unknown> =>
  page.waitForFunction(
    () => {
      const game = (window as BootedGameWindow).game!
      const { pending, graph } = game.renderer.getSceneGraphInfo()
      // The graph follows the canvas once a new size has held still, so compare it with the canvas too.
      return !pending && graph?.width === game.engine.getRenderWidth(true) && game.staticSceneGate.state === 'frozen'
    },
    undefined,
    { timeout: 120_000 },
  )

function snapshot(page: Page) {
  return page.evaluate(() => {
    const game = (window as BootedGameWindow).game!
    const { scene, renderer } = game
    const graph = renderer.getSceneGraphInfo().graph!
    const map = game.dynamicShadowGenerator.getShadowMap()!
    return {
      level: renderer.getGraphicsInfo()!.level,
      step: renderer.getGraphicsInfo()!.step,
      nodes: graph.nodes,
      samples: graph.samples,
      size: [graph.width, graph.height],
      byPostProcess: scene.imageProcessingConfiguration.applyByPostProcess,
      shadowsEnabled: scene.shadowsEnabled,
      shadowMap: map.getSize().width,
      dynamicCasters: map.renderList?.length ?? 0,
      staticPcf: game.shadowGenerator.usePercentageCloserFiltering,
      staticShadowRefresh: game.shadowGenerator.getShadowMap()!.refreshRate,
      frozenMaterials: scene.materials.filter((m) => m.isFrozen).length,
      backboxEffects: game.display.getDisplayState(),
      effectsReduced: game.effects.areEffectsReduced(),
    }
  })
}

const step = (page: Page, direction: 'down' | 'up'): Promise<boolean> =>
  page.evaluate(
    (d) => ((window as BootedGameWindow).game!.renderer as unknown as QualityProbe).quality!.step(d),
    direction,
  )

test('a full trip down the ladder and back up leaves the picture as it was', async ({ page }) => {
  test.setTimeout(480_000)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (/Error compiling effect|Unable to compile|GL_INVALID|threw/i.test(m.text())) errors.push(m.text())
  })
  await page.setViewportSize({ width: 640, height: 360 })
  // `dynres` / `governor`: both are off under automation. The boot hold and the slow frames would move
  // the ladder under us, so the frame samples are cut off below and only `step()` moves it.
  await page.goto('/?renderer=webgl2&dynres=1&governor=1')
  await page.waitForFunction(() => (window as BootedGameWindow).game?.ready && (window as BootedGameWindow).game!.renderer.getGraphicsInfo(), undefined, { timeout: 90_000 })
  await page.evaluate(() => {
    const game = (window as BootedGameWindow).game!
    // `frameSystem` is what the scheduler calls every frame.
    const { quality } = game.renderer as unknown as { quality: { frameSystem: { update(): void } } }
    quality.frameSystem.update = () => undefined
    game.renderer.applyQualityTier('high' as never)
    game.cameraController!.setMachineView(false)
  })
  await settled(page)
  const before = await snapshot(page)
  const meanBefore = await presentedMean(page)
  expect(before.step).toBe('full')
  expect(meanBefore).toBeGreaterThan(DRAWN)

  const steps: string[] = []
  while (await step(page, 'down')) {
    await settled(page)
    const now = await snapshot(page)
    if (steps.at(-1) !== now.step) steps.push(now.step)
    // Never the wrong picture, only a simpler one: graded, anti-aliased, shadowed, about as bright.
    expect(now.nodes, now.step).toContain('scene:imageProcessing')
    expect(now.samples > 1 || now.nodes.includes('scene:fxaa'), `${now.step}: anti-aliased`).toBe(true)
    expect(now, now.step).toMatchObject({ byPostProcess: true, shadowsEnabled: true, dynamicCasters: before.dynamicCasters })
    expect(Math.abs((await presentedMean(page)) / meanBefore - 1), `${now.step}: brightness`).toBeLessThan(0.15)
  }
  // No `heavy-passes`: a software rasteriser never has them.
  expect(steps).toEqual(['resolution', 'shadows', 'medium', 'low', 'effects'])
  const bottom = await snapshot(page)
  expect(bottom.level).toMatchObject({ tier: 'low', scale: 0.5, reducedShadows: true, reducedEffects: true })
  expect(bottom).toMatchObject({ shadowMap: 512, effectsReduced: true, staticPcf: false })

  while (await step(page, 'up')) await settled(page)
  expect(await snapshot(page)).toEqual(before)
  expect(Math.abs((await presentedMean(page)) / meanBefore - 1), 'brightness after the trip').toBeLessThan(0.05)
  expect(errors).toEqual([])
})

test('the pause menu offers Auto by default, and a pick is a ceiling that comes back on the next boot', async ({ page }) => {
  test.setTimeout(240_000)
  const boot = async (): Promise<void> => {
    await page.goto('/?renderer=webgl2')
    await page.waitForFunction(() => (window as BootedGameWindow).game?.ready && (window as BootedGameWindow).game!.renderer.getGraphicsInfo(), undefined, { timeout: 90_000 })
  }
  const info = () => page.evaluate(() => (window as BootedGameWindow).game!.renderer.getGraphicsInfo()!)
  await page.setViewportSize({ width: 640, height: 360 })
  await boot()
  const auto = await info()
  await page.evaluate(async () => {
    const game = (window as BootedGameWindow).game!
    await game.startGame()
    game.togglePause()
  })
  const select = page.locator('#pause-menu-panel select[data-setting="qualityPreset"]')
  await expect(select).toHaveValue('auto')
  await select.selectOption('low')
  expect(await info()).toMatchObject({ level: { tier: 'low' }, ceiling: { tier: 'low' }, reason: 'player chose low' })

  await boot()
  expect(await info()).toMatchObject({ level: { tier: 'low' }, ceiling: { tier: 'low' } })
  expect(auto.ceiling.tier).not.toBe('low')
})
