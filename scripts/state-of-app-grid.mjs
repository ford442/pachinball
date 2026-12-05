#!/usr/bin/env node
/**
 * "State of the App" screenshot grid (Release 3/5, #577): boots a deployed URL and captures what a
 * reviewer needs to judge the visual state of the build, then lays the captures out as one contact sheet.
 *
 *   - every viewport (360x640 ... 2560x1440, three landscape) x one non-default cabinet preset, in play
 *     (and the menu at the default preset)
 *   - all four cabinet presets at a phone and a desktop viewport
 *   - every quality tier (LOW / MEDIUM / HIGH) in play
 *   - the loading, boot-failure and empty / offline states (leaderboard, name entry, game over)
 *   - every console message, page error, failed request and 4xx/5xx of all of it (`report.json`)
 *
 * Read-only: GET requests, clicking START and driving the page's own UI in throwaway browser profiles.
 *
 *   node scripts/state-of-app-grid.mjs --url https://host/pachinball-staging/ --out state-of-app-grid
 *   node scripts/state-of-app-grid.mjs --url http://localhost:4174/ --out /tmp/x --only states
 *
 * `--only viewports|presets|tiers|states` runs one group. `--executable` / $CHROMIUM_PATH points at a
 * Chromium when Playwright's own download is absent. Output: `<out>/*.png`, `<out>/grid.png`,
 * `<out>/grid.html`, `<out>/report.json`.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { chromium, devices } from '@playwright/test'

function parseArgs(argv) {
  const opts = { url: '', out: 'state-of-app-grid', executable: process.env.CHROMIUM_PATH || undefined, only: '' }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--url') opts.url = argv[++i] ?? ''
    else if (a === '--out') opts.out = argv[++i] ?? opts.out
    else if (a === '--executable') opts.executable = argv[++i]
    else if (a === '--only') opts.only = argv[++i] ?? ''
    else throw new Error(`unknown argument ${a}`)
  }
  if (!opts.url) throw new Error('--url is required')
  if (!opts.url.endsWith('/') && !/\.html?$/.test(opts.url)) opts.url += '/'
  return opts
}

const VIEWPORTS = [
  { name: '360x640', width: 360, height: 640, touch: true },
  { name: '390x844', width: 390, height: 844, touch: true },
  { name: '768x1024', width: 768, height: 1024, touch: true },
  { name: '1366x768', width: 1366, height: 768, touch: false },
  { name: '1920x1080', width: 1920, height: 1080, touch: false },
  { name: '2560x1440', width: 2560, height: 1440, touch: false },
  { name: '844x390 landscape', width: 844, height: 390, touch: true },
  { name: '640x360 landscape', width: 640, height: 360, touch: true },
  { name: '1024x768 landscape', width: 1024, height: 768, touch: true },
]
const CABINETS = ['classic', 'neo', 'vertical', 'wide']
const QUERY = '?renderer=webgl2&noopt=1'
const ARGS = ['--no-sandbox', '--disable-setuid-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']

const slug = (s) => s.replace(/[^a-z0-9]+/gi, '-').toLowerCase()

/** Everything the page said, for the report. */
function observe(page, label, report) {
  const entry = { label, console: [], pageErrors: [], failedRequests: [] }
  report.sessions.push(entry)
  page.on('console', (m) => entry.console.push({ type: m.type(), text: m.text().slice(0, 400) }))
  page.on('pageerror', (e) => entry.pageErrors.push(e.message))
  page.on('requestfailed', (r) => entry.failedRequests.push({ url: r.url(), error: r.failure()?.errorText ?? '' }))
  page.on('response', (r) => {
    if (r.status() >= 400) entry.failedRequests.push({ url: r.url(), error: `HTTP ${r.status()}` })
  })
}

async function newPage(browser, vp, report, label, extra = {}) {
  const context = await browser.newContext({
    ...(vp.touch ? { ...devices['Pixel 7'], hasTouch: true, isMobile: Math.min(vp.width, vp.height) < 800 } : {}),
    viewport: { width: vp.width, height: vp.height },
    serviceWorkers: 'block',
    ...extra,
  })
  const page = await context.newPage()
  observe(page, label, report)
  return { context, page }
}

/** Wait until the engine has drawn `n` more frames (software GL at a phone's DPR runs at ~1 fps). */
async function settle(page, n, timeout = 90_000) {
  const from = await page.evaluate(() => window.game.engine.frameId)
  await page.waitForFunction((f) => window.game.engine.frameId >= f.from + f.n, { from, n }, { timeout })
}

async function boot(page, url) {
  await page.goto(new URL(QUERY, url).href, { waitUntil: 'load', timeout: 120_000 })
  await page.waitForFunction(() => !!window.game?.ready, undefined, { timeout: 180_000 })
  await page.evaluate(() => window.game.performanceMonitor.setOnSustainedJank(null))
  await settle(page, 4)
  await page.waitForTimeout(1500)
}

async function play(page) {
  await page.locator('#start-btn').click()
  await page.waitForFunction(() => window.game?.stateManager?.isPlaying?.() === true, undefined, { timeout: 90_000 })
  // Software GL at a phone's DPR runs at ~1 fps: a fixed delay can fire before the first frame has presented
  // (a flat grey cabinet). Wait for the engine to have drawn a few frames instead.
  await settle(page, 4)
  await page.waitForTimeout(1500)
}

async function shot(page, opts, shots, name, caption, group) {
  const file = `${slug(name)}.png`
  // a shot that follows a UI change (preset, tier, overlay) must show a frame drawn after it; the failure
  // pages have no game, so only wait when there is one
  if (await page.evaluate(() => !!window.game?.engine)) await settle(page, 2, 20_000).catch(() => undefined) // a paused state draws nothing
  await page.screenshot({ path: path.join(opts.out, file) })
  shots.push({ file, caption, group })
  console.log(`  captured ${file}`)
}

async function viewportsAndPresets(browser, opts, report, shots) {
  for (const vp of VIEWPORTS) {
    console.log(`viewport ${vp.name}`)
    const { context, page } = await newPage(browser, vp, report, `viewport ${vp.name}`)
    try {
      await boot(page, opts.url)
      await shot(page, opts, shots, `menu ${vp.name}`, `${vp.name} menu (classic)`, 'viewports')
      await page.evaluate(() => window.game.cabinetManager.loadCabinetPreset('neo'))
      await page.waitForTimeout(800)
      await play(page)
      await shot(page, opts, shots, `play ${vp.name} neo`, `${vp.name} playing (neo)`, 'viewports')
    } catch (err) {
      report.errors.push(`viewport ${vp.name}: ${err instanceof Error ? err.message : err}`)
      await page.screenshot({ path: path.join(opts.out, `failed-${slug(vp.name)}.png`) }).catch(() => {})
    }
    await context.close()
  }
  if (opts.only && opts.only !== 'presets') return
  for (const vp of [VIEWPORTS[1], VIEWPORTS[3]]) {
    console.log(`presets ${vp.name}`)
    const { context, page } = await newPage(browser, vp, report, `presets ${vp.name}`)
    try {
      await boot(page, opts.url)
      for (const cabinet of CABINETS) {
        await page.evaluate((c) => window.game.cabinetManager.loadCabinetPreset(c), cabinet)
        await page.waitForTimeout(1200)
        await shot(page, opts, shots, `preset ${cabinet} ${vp.name}`, `${vp.name} ${cabinet}`, 'presets')
      }
    } catch (err) {
      report.errors.push(`presets ${vp.name}: ${err instanceof Error ? err.message : err}`)
    }
    await context.close()
  }
}

async function tiers(browser, opts, report, shots) {
  const vp = VIEWPORTS[3]
  console.log('quality tiers')
  const { context, page } = await newPage(browser, vp, report, 'quality tiers')
  try {
    await boot(page, opts.url)
    await play(page)
    for (const tier of ['low', 'medium', 'high']) {
      await page.evaluate((t) => window.game.renderer.applyQualityTier(t), tier)
      await page.waitForFunction(
        () => {
          const r = window.game.renderer.getSceneGraphInfo()
          return !r.pending && r.plan !== null && (r.plan.nodes.length === 0 || r.graph !== null)
        },
        undefined,
        { timeout: 120_000 },
      )
      await page.waitForTimeout(1200)
      const plan = await page.evaluate(() => window.game.renderer.getSceneGraphInfo().plan?.nodes.join(' > '))
      await shot(page, opts, shots, `tier ${tier}`, `${tier.toUpperCase()}: ${plan}`, 'tiers')
    }
  } catch (err) {
    report.errors.push(`tiers: ${err instanceof Error ? err.message : err}`)
  }
  await context.close()
}

async function states(browser, opts, report, shots) {
  for (const vp of [VIEWPORTS[1], VIEWPORTS[3]]) {
    console.log(`states ${vp.name}`)
    // loading: the physics wasm is held back so the boot is observable
    {
      const { context, page } = await newPage(browser, vp, report, `loading ${vp.name}`)
      let release = () => {}
      const gate = new Promise((r) => (release = r))
      await page.route('**/wasm/PhysicsModule.wasm', async (route) => {
        await gate
        await route.continue()
      })
      try {
        await page.goto(new URL(QUERY, opts.url).href, { waitUntil: 'commit' })
        await page.locator('#boot-progress').waitFor({ state: 'visible', timeout: 60_000 })
        await page.waitForTimeout(600)
        await shot(page, opts, shots, `state loading ${vp.name}`, `${vp.name} loading (progress, Start disabled)`, 'states')
      } catch (err) {
        report.errors.push(`loading ${vp.name}: ${err instanceof Error ? err.message : err}`)
      }
      release()
      await context.close()
    }
    // boot failure: no WebGL context, no WASM
    {
      const { context, page } = await newPage(browser, vp, report, `boot failure ${vp.name}`)
      await context.addInitScript(() => {
        const real = HTMLCanvasElement.prototype.getContext
        HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
          if (/webgl/i.test(type)) return null
          return real.call(this, type, ...rest)
        }
        Object.defineProperty(navigator, 'gpu', { value: undefined, configurable: true })
      })
      await page.route(/wasm\/PhysicsModule|assets\/rapier/, (route) => route.abort())
      try {
        await page.goto(new URL(QUERY, opts.url).href)
        await page.locator('#boot-error').waitFor({ state: 'visible', timeout: 60_000 })
        await page.waitForTimeout(500)
        await shot(page, opts, shots, `state error ${vp.name}`, `${vp.name} boot failure (no WebGL, no WASM)`, 'states')
      } catch (err) {
        report.errors.push(`boot failure ${vp.name}: ${err instanceof Error ? err.message : err}`)
      }
      await context.close()
    }
    // empty / offline leaderboard, name entry, game over
    {
      const { context, page } = await newPage(browser, vp, report, `empty states ${vp.name}`)
      try {
        await boot(page, opts.url)
        await page.evaluate(() => window.game.overlays.ensure())
        await context.setOffline(true)
        await page.evaluate(() => window.game.overlays.leaderboard.show())
        await page.locator('#leaderboard-scores').waitFor({ state: 'visible' })
        await page.waitForFunction(() => document.getElementById('leaderboard-scores')?.textContent?.trim().length > 0, undefined, { timeout: 20_000 })
        await page.waitForTimeout(400)
        await shot(page, opts, shots, `state leaderboard ${vp.name}`, `${vp.name} leaderboard (empty / offline)`, 'states')
        await page.evaluate(() => window.game.overlays.leaderboard.hide())
        await context.setOffline(false)
        await page.evaluate(() => void window.game.overlays.nameEntry.show(12345, 3))
        await page.waitForTimeout(500)
        await shot(page, opts, shots, `state name entry ${vp.name}`, `${vp.name} name entry`, 'states')
        await page.evaluate(() => window.game.overlays.nameEntry.hide())
        await page.evaluate(() => {
          const s = window.game.screens
          s.startScreen.classList.add('hidden')
          s.gameOverScreen.classList.remove('hidden')
        })
        await page.waitForTimeout(400)
        await shot(page, opts, shots, `state game over ${vp.name}`, `${vp.name} game over`, 'states')
      } catch (err) {
        report.errors.push(`empty states ${vp.name}: ${err instanceof Error ? err.message : err}`)
      }
      await context.close()
    }
  }
}

/** One contact sheet: every capture, labelled, grouped. Rendered with the same browser. */
async function contactSheet(browser, opts, shots) {
  const groups = ['viewports', 'presets', 'tiers', 'states']
  const titles = {
    viewports: 'Viewports x cabinet preset (menu: classic, play: neo)',
    presets: 'Cabinet presets (390x844 and 1366x768)',
    tiers: 'Quality tiers (1366x768, play)',
    states: 'Loading, boot failure, empty / offline, name entry, game over',
  }
  const html = `<!doctype html><meta charset="utf-8"><style>
    body{margin:0;background:#101018;color:#cfd8e3;font:13px system-ui,sans-serif;padding:16px;width:1800px}
    h2{margin:22px 0 8px;font-size:16px;color:#7fe9ff}
    .row{display:flex;flex-wrap:wrap;gap:12px;align-items:flex-start}
    figure{margin:0;display:flex;flex-direction:column;gap:4px}
    img{height:300px;width:auto;border:1px solid #333;display:block;background:#000}
    figcaption{max-width:340px}
  </style><body><h1 style="margin:0;font-size:20px">State of the App: ${opts.url}</h1>
  ${groups
    .filter((g) => shots.some((s) => s.group === g))
    .map(
      (g) =>
        `<h2>${titles[g]}</h2><div class="row">${shots
          .filter((s) => s.group === g)
          .map((s) => `<figure><img src="${s.file}"><figcaption>${s.caption}</figcaption></figure>`)
          .join('')}</div>`,
    )
    .join('')}</body>`
  const htmlPath = path.resolve(opts.out, 'grid.html')
  writeFileSync(htmlPath, html)
  const context = await browser.newContext({ viewport: { width: 1832, height: 900 } })
  const page = await context.newPage()
  await page.goto(`file://${htmlPath}`)
  await page.waitForLoadState('load')
  await page.screenshot({ path: path.join(opts.out, 'grid.png'), fullPage: true })
  await context.close()
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  mkdirSync(opts.out, { recursive: true })
  const report = { url: opts.url, capturedAt: new Date().toISOString(), sessions: [], errors: [] }
  try {
    const res = await fetch(new URL('build-info.json', opts.url), { cache: 'no-store' })
    report.buildInfo = res.ok ? await res.json() : { error: `HTTP ${res.status}` }
  } catch (err) {
    report.buildInfo = { error: err instanceof Error ? err.message : String(err) }
  }

  const browser = await chromium.launch({ executablePath: opts.executable, args: ARGS })
  const shots = []
  try {
    const want = (g) => !opts.only || opts.only === g || (g === 'viewports' && opts.only === 'presets')
    if (want('viewports')) await viewportsAndPresets(browser, opts, report, shots)
    if (want('tiers')) await tiers(browser, opts, report, shots)
    if (want('states')) await states(browser, opts, report, shots)
    await contactSheet(browser, opts, shots)
  } finally {
    await browser.close()
  }

  // The zero-errors criterion: console.error, uncaught errors, failed or 4xx/5xx requests. The boot-failure
  // session aborts the wasm on purpose and the empty-state session goes offline on purpose: their noise is
  // expected, kept in report.json, and left out of the totals.
  const expected = /^(boot failure|empty states)/
  const counted = report.sessions.filter((s) => !expected.test(s.label))
  const consoleErrors = counted.flatMap((s) => s.console.filter((m) => m.type === 'error').map((m) => `${s.label}: ${m.text}`))
  const pageErrors = counted.flatMap((s) => s.pageErrors.map((e) => `${s.label}: ${e}`))
  const failed = counted.flatMap((s) => s.failedRequests.map((r) => `${s.label}: ${r.error} ${r.url}`))
  report.summary = { captures: shots.length, consoleErrors, pageErrors, failedRequests: failed, captureErrors: report.errors }
  writeFileSync(path.join(opts.out, 'report.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify({ ...report.summary, consoleErrors: consoleErrors.length, pageErrors: pageErrors.length, failedRequests: failed.length }, null, 2))
  if (report.errors.length > 0) process.exitCode = 1
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
