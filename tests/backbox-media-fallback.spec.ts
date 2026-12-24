import { expect, test, type Page } from '@playwright/test'
import type { DisplayState } from '../src/display/display-types'
import type { GameTestWindow } from './game-test-handle'

/**
 * A state's clip and poster both fail: the reels show and the failed poster's mesh is hidden, in the real engine
 * (the Vitest suite mocks Babylon, whose failed `Texture` renders a red / black checkerboard in front of the reels).
 */

/** The bundled state media; not the character takes under `backbox/nexus/`. */
const STATE_MEDIA = /\/backbox\/(attract|reach|fever|jackpot)\.(mp4|png)/

// A service worker would answer the media requests before `page.route` sees them.
test.use({ serviceWorkers: 'block' })

interface MeshLayer {
  getMeshes(): { isVisible: boolean }[]
}
/** Private in TS (DisplaySystem has no accessor for its layers), plain properties at runtime. */
interface DisplayInternals {
  reelsLayer: MeshLayer
  videoLayer: MeshLayer
  imageLayer: MeshLayer
}

const layers = (page: Page) =>
  page.evaluate(() => {
    const display = (window as GameTestWindow).game!.display!
    const internals = display as unknown as DisplayInternals // private layers, see DisplayInternals
    const shown = (layer: MeshLayer) => layer.getMeshes().some((m) => m.isVisible)
    return {
      state: display.getDisplayState() as string,
      reels: shown(internals.reelsLayer),
      video: shown(internals.videoLayer),
      image: shown(internals.imageLayer),
    }
  })

const enter = (page: Page, state: `${DisplayState}`) =>
  page.evaluate((s) => (window as GameTestWindow).game!.eventBus.emit('display:set', s as DisplayState), state)

/** The clip and poster fail asynchronously, on SwiftShader frames that can take seconds. */
const POLL = { timeout: 30_000 }

const expectReelsOnly = (page: Page, state: `${DisplayState}`) =>
  expect.poll(() => layers(page), POLL).toEqual({ state, reels: true, video: false, image: false })

test('failed backbox media falls back to the reels, and recovers on a later state entry', async ({ page }) => {
  // One boot for every case: a boot takes tens of seconds on SwiftShader.
  test.setTimeout(240_000)
  await page.setViewportSize({ width: 640, height: 360 })
  const aborted = new Set<string>()
  await page.route(STATE_MEDIA, (route) => {
    aborted.add(new URL(route.request().url()).pathname.split('/').pop()!)
    return route.abort('failed')
  })
  await page.goto('/?renderer=webgl2&noopt=1')
  await page.waitForFunction(() => !!(window as GameTestWindow).game?.ready, undefined, { timeout: 90_000 })

  await test.step('boot (IDLE, showReels: false)', async () => {
    await expectReelsOnly(page, 'idle')
    expect([...aborted].sort()).toEqual(['attract.mp4', 'attract.png'])
  })

  // PORTAL_OPEN inherits the attract media. JACKPOT is left out: a bare `display:set jackpot` reverts on the next tick.
  for (const state of ['reach', 'idle', 'fever', 'idle', 'portal_open', 'idle'] as const) {
    await test.step(`-> ${state}`, async () => {
      await enter(page, state)
      await expectReelsOnly(page, state)
    })
  }

  await test.step('media back: re-entering IDLE hides the reels', async () => {
    await page.unroute(STATE_MEDIA)
    await enter(page, 'reach')
    await enter(page, 'idle')
    // Bundled Chromium may have no H.264; the poster alone satisfies the fallback then.
    const h264 = await page.evaluate(
      () => document.createElement('video').canPlayType('video/mp4; codecs="avc1.42E01E"') !== '',
    )
    await expect
      .poll(() => layers(page), POLL)
      .toEqual({ state: 'idle', reels: false, video: h264, image: !h264 })
    if (!h264) {
      // Not just "still loading": once the clip has failed as well, the loaded poster holds the reels off.
      await expect
        .poll(() => page.evaluate(() => document.querySelectorAll('video').length), POLL)
        .toBe(0)
      expect(await layers(page)).toEqual({ state: 'idle', reels: false, video: false, image: true })
    }
  })
})
