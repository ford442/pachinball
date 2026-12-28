/**
 * Release 3/5 (#577): visual polish and cross-viewport audit of the PRODUCTION build.
 *
 *   npm run build && npx playwright test -c playwright.visual.config.ts
 *
 * What it pins (each is a test, so a regression names itself):
 *   - viewport matrix: 360x640, 390x844, 768x1024, 1366x768, 1920x1080, 2560x1440 plus the landscape
 *     phones/tablet: nothing scrolls, the layout viewport is not widened, the cabinet / Start / HUD /
 *     touch controls are inside the screen, the pickers do not sit on the flippers, touch targets
 *     are >= 44 px, safe-area insets are respected (CDP inset override);
 *   - cabinet presets: all four frame at every viewport and draw both the backbox and the playfield;
 *   - quality tiers: the post-process plan per tier (FXAA on LOW, 4x MSAA on MEDIUM/HIGH, HIGH-only
 *     passes only where they can run), no compile errors, a frame that is neither black nor blown out;
 *   - backbox IDLE -> REACH -> FEVER (-> JACKPOT), and WGSL == GLSL when a WebGPU adapter exists;
 *   - states: loading (progress, no blank canvas), boot failure (readable, not a white page), empty /
 *     offline leaderboard, name entry, game over;
 *   - text: WCAG AA contrast of every visible text node against the real pixels behind it, and a
 *     visible focus ring on every menu button;
 *   - zero console errors / page errors / failed or 4xx requests across all of it.
 * The toHaveScreenshot baselines pin layout with the canvas hidden (tests/visual-audit.css).
 */
import { expect, test, type Page, type TestInfo } from '@playwright/test'
import type { BootedGameWindow } from './game-test-handle'

type Win = BootedGameWindow
type Rect = { l: number; t: number; r: number; b: number }
type Viewport = { name: string; width: number; height: number; touch: boolean }
type Cabinet = 'classic' | 'neo' | 'vertical' | 'wide'

const VIEWPORTS: Viewport[] = [
  { name: '360x640', width: 360, height: 640, touch: true },
  { name: '390x844', width: 390, height: 844, touch: true },
  { name: '768x1024', width: 768, height: 1024, touch: true },
  { name: '1366x768', width: 1366, height: 768, touch: false },
  { name: '1920x1080', width: 1920, height: 1080, touch: false },
  { name: '2560x1440', width: 2560, height: 1440, touch: false },
  // landscape: a phone, a small phone, a tablet
  { name: '844x390-landscape', width: 844, height: 390, touch: true },
  { name: '640x360-landscape', width: 640, height: 360, touch: true },
  { name: '1024x768-landscape', width: 1024, height: 768, touch: true },
]
const CABINETS: Cabinet[] = ['classic', 'neo', 'vertical', 'wide']
const QUERY = '?renderer=webgl2&noopt=1'

/** WCAG 2.x AA. */
const AA_NORMAL = 4.5
const AA_LARGE = 3
const TOUCH_TARGET = 44

// ---------------------------------------------------------------------------------------------
// Console / network budget: the zero-errors acceptance criterion, collected for every test.
// ---------------------------------------------------------------------------------------------

type Watch = { problems: string[] }

function watch(page: Page): Watch {
  const w: Watch = { problems: [] }
  page.on('console', (m) => {
    if (m.type() === 'error') w.problems.push(`console.error: ${m.text()} (${m.location().url})`)
  })
  page.on('pageerror', (e) => w.problems.push(`pageerror: ${e.message}`))
  page.on('requestfailed', (r) => w.problems.push(`requestfailed: ${r.url()} ${r.failure()?.errorText ?? ''}`))
  page.on('response', (r) => {
    if (r.status() >= 400) w.problems.push(`HTTP ${r.status()}: ${r.url()}`)
  })
  return w
}

// ---------------------------------------------------------------------------------------------
// Boot and probes
// ---------------------------------------------------------------------------------------------

async function boot(page: Page, query = QUERY): Promise<void> {
  await page.goto(query)
  await page.waitForFunction(() => !!(window as Win).game?.ready, undefined, { timeout: 120_000 })
  // A slow software run must not drop the quality tier under the assertions.
  await page.evaluate(() => (window as Win).game!.performanceMonitor.setOnSustainedJank(null))
  await page.waitForTimeout(1_000)
}

async function startGame(page: Page): Promise<void> {
  await page.locator('#start-btn').click()
  await page.waitForFunction(() => (window as Win).game?.stateManager?.isPlaying() === true, undefined, { timeout: 60_000 })
  await page.waitForTimeout(1_500)
}

function inside(inner: Rect, outer: Rect, tolerance = 1): boolean {
  return inner.l >= outer.l - tolerance && inner.t >= outer.t - tolerance && inner.r <= outer.r + tolerance && inner.b <= outer.b + tolerance
}
function overlaps(a: Rect, b: Rect): boolean {
  return a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b
}
const fmt = (r: Rect): string => `[${Math.round(r.l)},${Math.round(r.t)} → ${Math.round(r.r)},${Math.round(r.b)}]`

type Layout = {
  doc: { scrollWidth: number; scrollHeight: number; clientWidth: number; clientHeight: number; innerWidth: number; innerHeight: number }
  rects: Record<string, Rect | null>
  coarse: boolean
}

async function layout(page: Page): Promise<Layout> {
  return page.evaluate(() => {
    const de = document.documentElement
    const rect = (selector: string): Rect | null => {
      const el = document.querySelector(selector)
      if (!el) return null
      const cs = getComputedStyle(el)
      if (cs.display === 'none' || cs.visibility === 'hidden') return null
      const b = el.getBoundingClientRect()
      return b.width === 0 && b.height === 0 ? null : { l: b.left, t: b.top, r: b.right, b: b.bottom }
    }
    const names: Record<string, string> = {
      cabinet: '#game-cabinet',
      canvas: '#pachinball-canvas',
      start: '#start-btn',
      startScreen: '#start-screen',
      settingsBtn: '#settings-btn',
      hud: '#hud',
      touch: '#touch-controls',
      cabinetSelector: '#cabinet-selector',
      mapSelector: '#map-selector',
      levelsSelector: '#levels-selector',
      hint: '#controls-hint',
    }
    const rects: Record<string, Rect | null> = {}
    for (const [key, selector] of Object.entries(names)) rects[key] = rect(selector)
    return {
      doc: {
        scrollWidth: de.scrollWidth,
        scrollHeight: de.scrollHeight,
        clientWidth: de.clientWidth,
        clientHeight: de.clientHeight,
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
      },
      rects,
      coarse: matchMedia('(pointer: coarse)').matches,
    }
  })
}

/** The page is exactly the screen: no scrollbar either way, and a phone did not widen its layout viewport. */
function expectNoScroll(l: Layout, vp: Viewport): void {
  expect.soft(l.doc.innerWidth, 'layout viewport widened (something overflows horizontally)').toBe(vp.width)
  expect.soft(l.doc.scrollWidth, 'horizontal scroll').toBeLessThanOrEqual(l.doc.clientWidth)
  expect.soft(l.doc.scrollHeight, 'vertical scroll').toBeLessThanOrEqual(l.doc.clientHeight)
}

type Canvas = { top: number; bottom: number; blown: number; black: number }

/**
 * Pixel statistics of the frame, read inside the frame it was drawn in (WebGL2). `top` is the mean
 * luma of the backbox third (upper 40 %), `bottom` of the playfield (lower 60 %); `blown` the share of
 * pixels with every channel >= 250 (bloom clipping), `black` the share under 8.
 */
function canvasStats(page: Page): Promise<Canvas> {
  return page.evaluate(
    () =>
      new Promise<Canvas>((resolve) => {
        const game = (window as Win).game!
        game.scene.onAfterRenderObservable.addOnce(() => {
          // WebGL2 only: `_gl` is the engine's internal context, read for a pixel probe.
          const gl = (game.engine as unknown as { _gl: WebGL2RenderingContext })._gl
          const w = game.engine.getRenderWidth(true)
          const h = game.engine.getRenderHeight(true)
          const px = new Uint8Array(w * h * 4)
          gl.bindFramebuffer(gl.FRAMEBUFFER, null)
          gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px)
          // readPixels rows run bottom-up: the first 60 % of rows are the playfield.
          const split = Math.floor(h * 0.6)
          let top = 0
          let bottom = 0
          let blown = 0
          let black = 0
          for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
              const i = (y * w + x) * 4
              const r = px[i]!
              const g = px[i + 1]!
              const b = px[i + 2]!
              const luma = (r + g + b) / 3
              if (y < split) bottom += luma
              else top += luma
              if (r >= 250 && g >= 250 && b >= 250) blown++
              if (luma < 8) black++
            }
          }
          resolve({ top: top / (w * (h - split)), bottom: bottom / (w * split), blown: blown / (w * h), black: black / (w * h) })
        })
      }),
  )
}

/** The table from the gameplay view averages ~150 on 0..255; a black frame is ~0-5. */
const DRAWN = 25

async function attachShot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  await testInfo.attach(`${name}.png`, { body: await page.screenshot(), contentType: 'image/png' })
}

// ---------------------------------------------------------------------------------------------
// Viewport matrix x cabinet presets
// ---------------------------------------------------------------------------------------------

for (const vp of VIEWPORTS) {
  test.describe(`viewport ${vp.name}`, () => {
    test.use({ viewport: { width: vp.width, height: vp.height }, hasTouch: vp.touch, isMobile: vp.touch && Math.min(vp.width, vp.height) < 800 })

    test(`menu, cabinet presets and play frame correctly @baseline`, async ({ page }, testInfo) => {
      // software GL renders a 2560x1440 canvas at a few frames per second
      test.setTimeout(vp.width >= 1920 ? 600_000 : 240_000)
      const budget = watch(page)
      await boot(page)

      // --- menu -------------------------------------------------------------------------------
      let l = await layout(page)
      expectNoScroll(l, vp)
      const screen: Rect = { l: 0, t: 0, r: vp.width, b: vp.height }
      expect.soft(l.rects.cabinet, 'cabinet rendered').not.toBeNull()
      expect.soft(inside(l.rects.cabinet!, screen), `cabinet ${fmt(l.rects.cabinet!)} inside the screen`).toBe(true)
      expect.soft(l.rects.start, 'Start button rendered').not.toBeNull()
      expect.soft(inside(l.rects.start!, screen), `Start ${fmt(l.rects.start!)} on screen (not below the fold)`).toBe(true)
      expect.soft(inside(l.rects.start!, l.rects.cabinet!), `Start ${fmt(l.rects.start!)} inside the cabinet`).toBe(true)
      expect.soft(l.coarse, 'pointer emulation').toBe(vp.touch)
      await expect(page).toHaveScreenshot(`menu-${vp.name}.png`)

      // --- every cabinet preset frames, from the gameplay view (the menu's machine view is mostly dark room) ---
      await page.evaluate(() => (window as Win).game!.cameraController.setMachineView(false))
      for (const cabinet of CABINETS) {
        await page.evaluate((c) => (window as Win).game!.cabinetManager.loadCabinetPreset(c), cabinet)
        expect.soft(await page.evaluate(() => (window as Win).game!.cabinetManager.getCurrentType()), `preset ${cabinet} active`).toBe(cabinet)
        await page.waitForTimeout(700)
        const c = await canvasStats(page)
        expect.soft(c.top, `${cabinet}: backbox half drawn (mean luma ${c.top.toFixed(1)})`).toBeGreaterThan(DRAWN)
        expect.soft(c.bottom, `${cabinet}: playfield half drawn (mean luma ${c.bottom.toFixed(1)})`).toBeGreaterThan(DRAWN)
        expect.soft(c.blown, `${cabinet}: blown-out share ${c.blown.toFixed(3)}`).toBeLessThan(0.2)
        l = await layout(page)
        expectNoScroll(l, vp)
        expect.soft(inside(l.rects.cabinet!, screen), `${cabinet}: cabinet inside the screen`).toBe(true)
        if (cabinet === 'neo' || cabinet === 'wide') await attachShot(page, testInfo, `preset-${cabinet}-${vp.name}`)
      }
      await page.evaluate(() => (window as Win).game!.cabinetManager.loadCabinetPreset('classic'))

      // --- play ----------------------------------------------------------------------------------
      await startGame(page)
      l = await layout(page)
      expectNoScroll(l, vp)
      expect.soft(l.rects.hud, 'HUD rendered').not.toBeNull()
      expect.soft(inside(l.rects.hud!, screen), `HUD ${fmt(l.rects.hud!)} not clipped by the screen`).toBe(true)
      expect.soft(inside(l.rects.hud!, l.rects.cabinet!), `HUD ${fmt(l.rects.hud!)} not clipped by the cabinet`).toBe(true)
      expect(await page.locator('#best').innerText(), 'HUD best read-out keeps its label').toMatch(/^Best: \d+/)
      if (vp.touch) {
        expect.soft(l.rects.touch, 'touch controls shown on a touch device').not.toBeNull()
        expect.soft(inside(l.rects.touch!, screen), 'touch controls on screen').toBe(true)
        for (const picker of ['cabinetSelector', 'mapSelector', 'levelsSelector'] as const) {
          const p = l.rects[picker]
          expect.soft(p === null || !overlaps(p, l.rects.touch!), `${picker} must not sit on the flipper buttons`).toBe(true)
        }
        expect.soft(!overlaps(l.rects.hud!, l.rects.touch!), `HUD ${fmt(l.rects.hud!)} must not run under the flipper buttons ${fmt(l.rects.touch!)}`).toBe(true)
        expect.soft(l.rects.hint, 'keyboard legend hidden on touch').toBeNull()
      } else {
        expect.soft(l.rects.touch, 'no touch controls on a mouse device').toBeNull()
      }
      const c = await canvasStats(page)
      expect.soft(c.top, 'play: backbox drawn').toBeGreaterThan(DRAWN)
      expect.soft(c.bottom, 'play: playfield drawn').toBeGreaterThan(DRAWN)
      await expect(page).toHaveScreenshot(`play-${vp.name}.png`)
      await attachShot(page, testInfo, `play-${vp.name}`)

      // --- touch targets, keyboard focus --------------------------------------------------------
      if (vp.touch) {
        const small = await smallTargets(page)
        expect.soft(small, `touch targets under ${TOUCH_TARGET}px: ${small.join('; ')}`).toEqual([])
      }
      expect(budget.problems, budget.problems.join('\n')).toEqual([])
    })
  })
}

type Box = { label: string; w: number; h: number }

/** Visible controls a finger has to hit that are smaller than 44 x 44 CSS px. */
function smallTargets(page: Page): Promise<string[]> {
  return page.evaluate((min) => {
    const out: string[] = []
    for (const el of document.querySelectorAll<HTMLElement>('button, select, a[href], input:not([type=hidden]), [role=button]')) {
      const cs = getComputedStyle(el)
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue
      const hiddenByAncestor = el.closest('.hidden, [hidden]')
      if (hiddenByAncestor) continue
      const b = el.getBoundingClientRect()
      if (b.width === 0 || b.height === 0) continue
      // A checkbox / range sits in its <label>: the label is the target.
      const box = el instanceof HTMLInputElement && el.closest('label') ? el.closest('label')!.getBoundingClientRect() : b
      if (box.width < min - 0.5 || box.height < min - 0.5) {
        const label: Box['label'] = `${el.tagName.toLowerCase()}#${el.id || el.className || el.getAttribute('aria-label') || ''}`
        out.push(`${label} ${Math.round(box.width)}x${Math.round(box.height)}`)
      }
    }
    return out
  }, TOUCH_TARGET)
}

// ---------------------------------------------------------------------------------------------
// Safe-area insets (CDP override: Chromium cannot be given a notch any other way)
// ---------------------------------------------------------------------------------------------

test.describe('safe-area insets', () => {
  for (const c of [
    { name: 'portrait notch', width: 390, height: 844, insets: { top: 47, bottom: 34, left: 0, right: 0 } },
    { name: 'landscape notch', width: 844, height: 390, insets: { top: 0, bottom: 21, left: 47, right: 47 } },
  ]) {
    test(`${c.name}: cabinet, HUD and touch controls stay inside the inset box`, async ({ browser }) => {
      const context = await browser.newContext({ viewport: { width: c.width, height: c.height }, hasTouch: true, isMobile: true })
      const page = await context.newPage()
      const cdp = await context.newCDPSession(page)
      try {
        await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: c.insets })
      } catch (err) {
        test.skip(true, `Emulation.setSafeAreaInsetsOverride unsupported by this Chromium: ${String(err)}`)
      }
      await boot(page)
      await startGame(page)
      const l = await layout(page)
      const safe: Rect = { l: c.insets.left, t: c.insets.top, r: c.width - c.insets.right, b: c.height - c.insets.bottom }
      expect.soft(inside(l.rects.cabinet!, safe), `cabinet ${fmt(l.rects.cabinet!)} inside ${fmt(safe)}`).toBe(true)
      expect.soft(inside(l.rects.hud!, safe), `HUD ${fmt(l.rects.hud!)} inside ${fmt(safe)}`).toBe(true)
      expect.soft(inside(l.rects.touch!, safe), `touch controls ${fmt(l.rects.touch!)} inside ${fmt(safe)}`).toBe(true)
      await context.close()
    })
  }
})

// ---------------------------------------------------------------------------------------------
// Quality tiers
// ---------------------------------------------------------------------------------------------

test.describe('quality tiers', () => {
  test.use({ viewport: { width: 1366, height: 768 } })
  type Plan = { plan: { nodes: string[]; msaaSamples: number; omitted: Array<{ node: string; reason: string }> } | null; graph: { nodes: string[]; samples: number } | null; pending: boolean; error: string | null }

  test('LOW / MEDIUM / HIGH render: FXAA on LOW, 4x MSAA above, heavy passes only where available, bloom not blown out', async ({ page }, testInfo) => {
    const budget = watch(page)
    const compile: string[] = []
    page.on('console', (m) => {
      if (/Error compiling effect|Unable to compile effect|Shader compilation/i.test(m.text())) compile.push(m.text())
    })
    await boot(page)
    const info = (): Promise<Plan> => page.evaluate(() => (window as Win).game!.renderer.getSceneGraphInfo() as unknown as Plan)
    const settle = (): Promise<unknown> =>
      page.waitForFunction(
        () => {
          const r = (window as Win).game!.renderer.getSceneGraphInfo()
          return !r.pending && r.plan !== null && (r.plan.nodes.length === 0 || r.graph !== null)
        },
        undefined,
        { timeout: 120_000 },
      )
    const heavy = ['ssao', 'ssr', 'motionBlur']

    for (const tier of ['low', 'medium', 'high'] as const) {
      await page.evaluate((t) => (window as Win).game!.renderer.applyQualityTier(t as never), tier)
      await settle()
      await page.waitForTimeout(800)
      const r = await info()
      expect(r.error, `${tier}: graph error`).toBeNull()
      const nodes = r.plan!.nodes
      if (tier === 'low') {
        expect(nodes, 'LOW keeps FXAA').toContain('fxaa')
        expect(nodes, 'LOW drops sharpen').not.toContain('sharpen')
        expect(r.plan!.msaaSamples, 'LOW has no MSAA').toBe(1)
        for (const h of heavy) expect(nodes, `LOW has no ${h}`).not.toContain(h)
      } else {
        expect(nodes, `${tier} has no FXAA (MSAA instead)`).not.toContain('fxaa')
        expect(r.plan!.msaaSamples, `${tier} is 4x MSAA`).toBe(4)
        expect(r.graph?.samples, `${tier} graph target samples`).toBe(4)
      }
      if (tier === 'medium') for (const h of heavy) expect(nodes, `MEDIUM has no ${h}`).not.toContain(h)
      if (tier === 'high') {
        // SSAO / SSR / motion blur are HIGH-only, and omitted (with a reason) where they cannot run: software GL, mobile.
        for (const h of heavy) {
          const planned = nodes.includes(h)
          const omitted = r.plan!.omitted.some((o) => o.node === h)
          expect(planned || omitted, `HIGH: ${h} is either planned or omitted with a reason`).toBe(true)
        }
      }
      const c = await canvasStats(page)
      expect.soft(c.top, `${tier}: backbox drawn`).toBeGreaterThan(DRAWN)
      expect.soft(c.bottom, `${tier}: playfield drawn`).toBeGreaterThan(DRAWN)
      expect.soft(c.blown, `${tier}: bloom blown-out share ${c.blown.toFixed(3)}`).toBeLessThan(0.2)
      await attachShot(page, testInfo, `tier-${tier}`)
    }
    expect(compile, compile.join('\n')).toEqual([])
    expect(budget.problems, budget.problems.join('\n')).toEqual([])
  })
})

// ---------------------------------------------------------------------------------------------
// Backbox display states, and WGSL == GLSL where a WebGPU adapter exists
// ---------------------------------------------------------------------------------------------

test.describe('backbox display', () => {
  test.use({ viewport: { width: 1366, height: 768 } })
  const STATES = ['idle', 'reach', 'fever', 'jackpot'] as const

  async function captureStates(page: Page, testInfo: TestInfo, tag: string): Promise<Record<string, Buffer>> {
    const shots: Record<string, Buffer> = {}
    const cab = (await layout(page)).rects.cabinet!
    // the backbox is the top 40 % of the cabinet
    const clip = { x: cab.l, y: cab.t, width: cab.r - cab.l, height: (cab.b - cab.t) * 0.4 }
    for (const state of STATES) {
      // set and read in one evaluate: a bare jackpot with no effects sequence leaves JACKPOT on the next tick
      const got = await page.evaluate((s) => {
        const g = (window as Win).game!
        g.eventBus.emit('display:set', s as never)
        return g.display.getDisplayState()
      }, state)
      expect(got, `display:set ${state}`).toBe(state)
      await page.waitForTimeout(900)
      shots[state] = await page.screenshot({ clip })
      await testInfo.attach(`backbox-${tag}-${state}.png`, { body: shots[state], contentType: 'image/png' })
    }
    return shots
  }

  test('IDLE -> REACH -> FEVER -> JACKPOT on WebGL2 (GLSL): drawn, no compile errors, no console errors', async ({ page }, testInfo) => {
    const budget = watch(page)
    await boot(page)
    await startGame(page)
    const shots = await captureStates(page, testInfo, 'glsl')
    for (const state of STATES) expect(shots[state]!.length, `${state} backbox crop is not an empty frame`).toBeGreaterThan(4_000)
    await page.evaluate(() => (window as Win).game!.eventBus.emit('display:set', 'idle' as never))
    expect(budget.problems, budget.problems.join('\n')).toEqual([])
  })

  test('WGSL (WebGPU) backbox matches GLSL (WebGL2) per state', async ({ page, browser }, testInfo) => {
    const adapter = await page.evaluate(async () => {
      const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu
      return gpu ? Boolean(await gpu.requestAdapter().catch(() => null)) : false
    })
    test.skip(!adapter, 'no WebGPU adapter in this environment (software-GL sandbox): WGSL parity cannot be rendered here')

    await boot(page, '?renderer=webgl2&noopt=1')
    await startGame(page)
    const glsl = await captureStates(page, testInfo, 'glsl-parity')
    const gpuPage = await (await browser.newContext({ viewport: { width: 1366, height: 768 } })).newPage()
    await boot(gpuPage, '?renderer=webgpu&noopt=1')
    expect(await gpuPage.evaluate(() => document.getElementById('pachinball-canvas')?.dataset.renderer)).toBe('webgpu')
    await startGame(gpuPage)
    const wgsl = await captureStates(gpuPage, testInfo, 'wgsl')
    for (const state of STATES) {
      const diff = await page.evaluate(
        async ([a, b]) => {
          const load = async (s: string): Promise<ImageData> => {
            const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${s}`)).blob())
            const cv = new OffscreenCanvas(bmp.width, bmp.height)
            const ctx = cv.getContext('2d')!
            ctx.drawImage(bmp, 0, 0)
            return ctx.getImageData(0, 0, bmp.width, bmp.height)
          }
          const [x, y] = [await load(a!), await load(b!)]
          if (x.width !== y.width || x.height !== y.height) return 1
          let sum = 0
          for (let i = 0; i < x.data.length; i += 4) sum += Math.abs(x.data[i]! - y.data[i]!) + Math.abs(x.data[i + 1]! - y.data[i + 1]!) + Math.abs(x.data[i + 2]! - y.data[i + 2]!)
          return sum / (x.data.length / 4) / (3 * 255)
        },
        [glsl[state]!.toString('base64'), wgsl[state]!.toString('base64')],
      )
      // different rasterisers and MSAA resolve differ by a few percent of the range; a missing pass is far more
      expect(diff, `${state}: mean per-channel difference WGSL vs GLSL`).toBeLessThan(0.08)
    }
  })
})

// ---------------------------------------------------------------------------------------------
// States: loading, boot failure, empty / offline, overlays
// ---------------------------------------------------------------------------------------------

test.describe('states', () => {
  for (const vp of [VIEWPORTS[1]!, VIEWPORTS[3]!]) {
    test.describe(vp.name, () => {
      test.use({ viewport: { width: vp.width, height: vp.height }, hasTouch: vp.touch, isMobile: vp.touch })

      test('loading: the menu shows progress and a disabled Start, never a blank page @baseline', async ({ page }) => {
        // hold the physics wasm so the boot is observable
        let release: () => void = () => {}
        const gate = new Promise<void>((r) => (release = r))
        await page.route('**/wasm/PhysicsModule.wasm', async (route) => {
          await gate
          await route.continue()
        })
        await page.goto(QUERY, { waitUntil: 'commit' })
        // `commit` returns before the render-blocking stylesheet: on a slow host the element exists, unstyled
        await page.waitForFunction(
          () => document.querySelectorAll('link[rel=stylesheet]').length > 0 && [...document.querySelectorAll<HTMLLinkElement>('link[rel=stylesheet]')].every((l) => l.sheet),
          undefined,
          { timeout: 60_000 },
        )
        await expect(page.locator('#boot-progress')).toBeVisible({ timeout: 30_000 })
        await expect(page.locator('#boot-progress-label')).toHaveText(/loading/i)
        await expect(page.locator('#start-btn')).toBeDisabled()
        const l = await layout(page)
        expectNoScroll(l, vp)
        await expect(page).toHaveScreenshot(`state-loading-${vp.name}.png`)
        release()
        await expect(page.locator('#start-btn')).toBeEnabled({ timeout: 120_000 })
        await expect(page.locator('#boot-progress')).toBeHidden()
      })

      test('boot failure (no WebGL, no WASM): a readable message, not a white page @baseline', async ({ browser }) => {
        const context = await browser.newContext({
          viewport: { width: vp.width, height: vp.height },
          hasTouch: vp.touch,
          isMobile: vp.touch,
        })
        // a context cannot lose WebGL, so the page does: no context is ever returned
        await context.addInitScript(() => {
          const real = HTMLCanvasElement.prototype.getContext
          HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
            if (/webgl/i.test(type)) return null
            return (real as (...a: unknown[]) => unknown).call(this, type, ...rest) as never
          } as typeof real
          Object.defineProperty(navigator, 'gpu', { value: undefined, configurable: true })
        })
        const page = await context.newPage()
        await page.route(/wasm\/PhysicsModule|assets\/rapier/, (route) => route.abort())
        await page.goto(QUERY)
        const banner = page.locator('#boot-error')
        await expect(banner).toBeVisible({ timeout: 60_000 })
        await expect(banner).toHaveAttribute('role', 'alert')
        await expect(banner).toContainText(/failed to start/i)
        const message = (await banner.locator('p').first().innerText()).trim()
        expect(message.length, 'the failure says what failed').toBeGreaterThan(10)
        await expect(page.locator('#start-btn')).toBeDisabled()
        await expect(page.locator('#boot-progress')).toContainText(/could not load/i)
        const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor)
        expect(bg, 'the page behind the message is the arcade room, not white').not.toBe('rgb(255, 255, 255)')
        expectNoScroll(await layout(page), vp)
        await expect(page).toHaveScreenshot(`state-error-${vp.name}.png`)
        await context.close()
      })

      test('empty and offline states: leaderboard, name entry, game over, fresh profile @baseline', async ({ page, context }) => {
        await boot(page)
        // a fresh profile: no best score, no campaign progress, the menu still reads
        await expect(page.locator('#best-score-menu')).toHaveText('0')

        // the overlay chunks load on first use: fetch them while online, then lose the network
        await page.evaluate(() => (window as Win).game!.overlays.ensure())
        // offline arcade: the leaderboard says so instead of an empty box
        await context.setOffline(true)
        await page.evaluate(() => (window as Win).game!.overlays.leaderboard.show())
        const list = page.locator('#leaderboard-scores')
        await expect(list).not.toBeEmpty({ timeout: 15_000 })
        const text = (await list.innerText()).trim()
        expect(text, 'leaderboard panel has a status, not a blank list').toMatch(/no scores yet|unavailable|loading|offline|\d+\./i)
        const panel = (await layout(page)).doc
        expect(panel.scrollWidth).toBeLessThanOrEqual(panel.clientWidth)
        const lb = await page.locator('#leaderboard-overlay').boundingBox()
        expect(lb!.x, 'leaderboard overlay inside the screen (left)').toBeGreaterThanOrEqual(0)
        expect(lb!.x + lb!.width, 'leaderboard overlay inside the screen (right)').toBeLessThanOrEqual(vp.width + 1)
        await expect(page).toHaveScreenshot(`state-leaderboard-${vp.name}.png`)
        await page.evaluate(() => (window as Win).game!.overlays.leaderboard.hide())
        await context.setOffline(false)

        // name entry
        await page.evaluate(() => void (window as Win).game!.overlays.nameEntry.show(12_345, 3))
        const entry = page.locator('#name-entry-overlay')
        await expect(entry).toBeVisible()
        const eb = await entry.locator('> *').first().boundingBox()
        expect(eb!.x + eb!.width, 'name entry inside the screen').toBeLessThanOrEqual(vp.width + 1)
        expect(eb!.x).toBeGreaterThanOrEqual(0)
        await expect(page).toHaveScreenshot(`state-nameentry-${vp.name}.png`)
        await page.evaluate(() => (window as Win).game!.overlays.nameEntry.hide())

        // game over, as the lifecycle shows it
        await page.evaluate(() => {
          const s = (window as Win).game!.screens
          s.startScreen!.classList.add('hidden')
          s.gameOverScreen!.classList.remove('hidden')
        })
        await expect(page.locator('#game-over-screen')).toBeVisible()
        expectNoScroll(await layout(page), vp)
        await expect(page).toHaveScreenshot(`state-gameover-${vp.name}.png`)
      })
    })
  }
})

// ---------------------------------------------------------------------------------------------
// Text and UI: contrast against the real pixels, focus ring
// ---------------------------------------------------------------------------------------------

test.describe('text and UI', () => {
  for (const vp of [VIEWPORTS[1]!, VIEWPORTS[3]!]) {
    test(`${vp.name}: WCAG AA contrast of HUD / menu / hint text over the rendered scene`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width: vp.width, height: vp.height })
      await boot(page)
      for (const phase of ['menu', 'play'] as const) {
        if (phase === 'play') await startGame(page)
        const failures = await contrastFailures(page)
        await attachShot(page, testInfo, `contrast-${phase}-${vp.name}`)
        expect(failures, `${phase}: text under AA\n${failures.join('\n')}`).toEqual([])
      }
    })
  }

  test('every menu control shows a focus ring when reached by keyboard', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 })
    await boot(page)
    const seen: string[] = []
    const missing: string[] = []
    for (let i = 0; i < 14; i++) {
      await page.keyboard.press('Tab')
      const f = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null
        if (!el || el === document.body) return null
        const cs = getComputedStyle(el)
        const shown = cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) >= 2
        return { id: `${el.tagName.toLowerCase()}#${el.id || el.className}`, shown, menuControl: !!el.closest('#menu-overlay') }
      })
      if (!f || !f.menuControl) continue
      seen.push(f.id)
      if (!f.shown) missing.push(f.id)
    }
    expect(seen.length, 'tabbed through the menu controls').toBeGreaterThanOrEqual(4)
    expect(missing, `controls without a visible :focus-visible ring: ${missing.join(', ')}`).toEqual([])
  })
})

/** Contrast of every visible text node against the pixels actually behind it (canvas frame + stacked backgrounds). */
async function contrastFailures(page: Page): Promise<string[]> {
  // 1. the scene and room with every DOM layer hidden: what the text sits on
  const hide = await page.addStyleTag({
    content: '#game-cabinet > *:not(canvas), #controls-hint, #boot-error, .toast, #power-toast { visibility: hidden !important }',
  })
  await page.waitForTimeout(250)
  const backdrop = (await page.screenshot()).toString('base64')
  await hide.evaluate((el) => (el as HTMLElement).remove())
  await page.waitForTimeout(100)
  // 2. every text node, its colour chain and its worst pixel
  return page.evaluate(
    async ([png, normal, large]) => {
      const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob())
      const cv = new OffscreenCanvas(bmp.width, bmp.height)
      const ctx = cv.getContext('2d', { willReadFrequently: true })!
      ctx.drawImage(bmp, 0, 0)
      const dpr = bmp.width / window.innerWidth

      type RGBA = [number, number, number, number]
      const parse = (c: string): RGBA => {
        const m = c.match(/rgba?\(([^)]+)\)/)
        if (!m) return [0, 0, 0, 0]
        const p = m[1]!.split(/[ ,/]+/).filter(Boolean).map(Number)
        return [p[0]!, p[1]!, p[2]!, p[3] ?? 1]
      }
      const over = (top: RGBA, bottom: [number, number, number]): [number, number, number] => [
        top[0] * top[3] + bottom[0] * (1 - top[3]),
        top[1] * top[3] + bottom[1] * (1 - top[3]),
        top[2] * top[3] + bottom[2] * (1 - top[3]),
      ]
      const lum = (c: [number, number, number]): number => {
        const f = (v: number): number => {
          const s = v / 255
          return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
        }
        return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2])
      }
      const ratio = (a: [number, number, number], b: [number, number, number]): number => {
        const [x, y] = [lum(a), lum(b)]
        return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
      }

      const out: string[] = []
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
      const seen = new Set<Element>()
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const el = n.parentElement
        if (!el || seen.has(el) || !n.textContent?.trim()) continue
        if (['SCRIPT', 'STYLE', 'OPTION', 'CANVAS'].includes(el.tagName)) continue
        seen.add(el)
        const cs = getComputedStyle(el)
        if (cs.display === 'none' || cs.visibility === 'hidden') continue
        if (el.closest('.hidden, [hidden], [disabled], [aria-hidden=true]')) continue
        // opacity down the chain, and the background layers stacked from the page down to the element
        let opacity = 1
        const layers: RGBA[] = []
        for (let e: Element | null = el; e; e = e.parentElement) {
          const s = getComputedStyle(e)
          opacity *= Number(s.opacity)
          const bg = parse(s.backgroundColor)
          if (bg[3] > 0) layers.unshift(bg)
        }
        if (opacity === 0) continue
        const range = document.createRange()
        range.selectNodeContents(n)
        const r = range.getBoundingClientRect()
        if (r.width < 2 || r.height < 2 || r.bottom < 0 || r.top > window.innerHeight || r.right < 0 || r.left > window.innerWidth) continue
        // clipped by an overflow ancestor (scrolled out of a menu): not on screen
        const topEl = document.elementFromPoint(Math.min(Math.max(r.left + r.width / 2, 0), window.innerWidth - 1), Math.min(Math.max(r.top + r.height / 2, 0), window.innerHeight - 1))
        if (!topEl || !(el.contains(topEl) || topEl.contains(el))) continue

        let fg = parse(cs.color)
        // outlined display text (the NEXUS title): transparent fill, the stroke is the glyph
        if (fg[3] === 0 && parseFloat(cs.webkitTextStrokeWidth) > 0) fg = parse(cs.webkitTextStrokeColor)
        const size = parseFloat(cs.fontSize)
        const bold = Number(cs.fontWeight) >= 700
        const need = size >= 24 || (bold && size >= 18.66) ? large : normal
        let worst = Infinity
        let worstAt = ''
        for (let i = 0; i < 6; i++) {
          for (let j = 0; j < 4; j++) {
            const px = Math.round((r.left + (r.width * (i + 0.5)) / 6) * dpr)
            const py = Math.round((r.top + (r.height * (j + 0.5)) / 4) * dpr)
            const d = ctx.getImageData(Math.min(px, bmp.width - 1), Math.min(py, bmp.height - 1), 1, 1).data
            let bg: [number, number, number] = [d[0]!, d[1]!, d[2]!]
            for (const layer of layers) bg = over(layer, bg)
            const text = over([fg[0], fg[1], fg[2], fg[3] * opacity], bg)
            const c = ratio(text, bg)
            if (c < worst) {
              worst = c
              worstAt = `bg rgb(${bg.map(Math.round).join(',')}) text rgb(${text.map(Math.round).join(',')})`
            }
          }
        }
        if (worst < need) out.push(`${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''} "${n.textContent.trim().slice(0, 28)}" ${worst.toFixed(2)}:1 < ${need}:1 (${size}px, ${worstAt})`)
      }
      return out
    },
    [backdrop, AA_NORMAL, AA_LARGE] as [string, number, number],
  )
}
