import { defineConfig, devices } from '@playwright/test'

/**
 * Release 3/5 (#577): the cross-viewport visual audit, run against the PRODUCTION build, never
 * the dev server. Build first (`npm run build`), then:
 *
 *   npx playwright test -c playwright.visual.config.ts                     # vite preview of dist/
 *   BASE_URL=https://host/pachinball-staging/ npx playwright test -c playwright.visual.config.ts \
 *       --grep-invert @baseline                                            # the deployed build
 *   npx playwright test -c playwright.visual.config.ts --update-snapshots  # refresh the baselines
 *
 * The baselines (tests/visual-audit.spec.ts-snapshots/) are DOM-layout baselines: the WebGL canvas
 * is hidden by tests/visual-audit.css so SwiftShader's frame noise cannot fail them; the canvas is
 * checked by pixel statistics instead (framing, not blown out, not black). They are pinned to the
 * Linux Chromium that CI runs. Against a deployed URL the baselines still apply (same bytes), but a
 * host that differs in fonts would need its own, hence the @baseline tag.
 */
const remote = process.env.BASE_URL
// a URL naming the page (…/index.html) is kept: the test host lists a bare folder instead of serving its index.html
const baseURL = remote ? (remote.endsWith('/') || /\.html?$/.test(remote) ? remote : `${remote}/`) : 'http://localhost:4174/'

export default defineConfig({
  testDir: 'tests',
  testMatch: '**/visual-audit.spec.ts',
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: process.env.CI ? 2 : 1,
  timeout: 240_000,
  expect: { timeout: 45_000, toHaveScreenshot: { animations: 'disabled', caret: 'hide', stylePath: './tests/visual-audit.css', maxDiffPixelRatio: 0.01, threshold: 0.2 } },
  reporter: [['list'], ['json', { outputFile: 'test-results/visual-audit.json' }]],
  ...(remote
    ? {}
    : {
        webServer: {
          command: 'npx vite preview --port 4174 --strictPort',
          url: 'http://localhost:4174',
          reuseExistingServer: !process.env.CI,
          timeout: 120_000,
        },
      }),
  use: {
    baseURL,
    trace: 'retain-on-failure',
    serviceWorkers: 'block',
    launchOptions: {
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-gpu-sandbox',
        '--use-gl=angle',
        '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader',
      ],
    },
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
})
