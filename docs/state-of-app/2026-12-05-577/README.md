# State of the App: Release 3/5 (#577)

Staging: <https://test.1ink.us/pachinball-staging/index.html>
Build served and tested: `67544e407f0f6919cc5ceda66b16e0c8192ca62e` (`build-info.json`: `buildId` `67544e407f0f`, `wasmSha256` `1965ebf4…7e2012`).
The evidence commit that adds this folder (and the settle fix in `scripts/state-of-app-grid.mjs`) changes nothing under `src/`.

| File | What |
|------|------|
| `grid.png` | Every viewport (9, portrait + landscape, neo play), all four cabinet presets at 390×844 and 1366×768, the LOW / MEDIUM / HIGH tiers, loading / boot-failure / offline-leaderboard / name-entry / game-over states |
| `before-after.png` | The same captures from the build before #577 next to the staging build |
| `grid-report.json` | 18 sessions, 39 captures: console messages, page errors, failed requests (all empty); the deliberate boot-failure and offline sessions are excluded from the count and listed separately |
| `boot-report.json` | `scripts/state-of-app.mjs`: desktop + Pixel 7 boot, console, `build-info.json` |
| `desktop-*.png`, `mobile-*.png` | menu and in-play shots from that script |
| `smoke-prod-staging.log` | Release 2/5 production smoke (`smoke-prod.spec.ts`, chromium + mobile-chrome): 2 passed |
| `visual-audit-staging.log` | `playwright.visual.config.ts` against staging: 22 passed, 1 skipped |
| `verify-live.log` | `scripts/verify-live.mjs` against the staging page: ok |

## How it was captured

The sandbox that ran these tests loses roughly 17 % of its requests to `test.1ink.us` (connection drops and 502 / 429, the
production site too), and a boot that loses one lazy chunk stalls on "Loading cabinet…". The runs therefore went through a
~60-line local relay that **fetches every response live from the staging origin**, retries a dropped or 429 / 5xx response and
forwards status, headers and body unchanged. The bytes under test are staging's (`verify-live` and an md5 comparison of
`index.html`, `sw.js` and `build-info.json` against `dist/` passed directly against the host). A run from CI's network does not
need the relay: `deploy-staging.yml` runs the same smoke, audit and capture against `STAGING_URL`.

## Not verified here

- WebGPU / WGSL parity and the HIGH-only SSAO / SSR / motion-blur look: the sandbox's software WebGPU device is lost as soon as a
  canvas presents (also on a local preview), so `webgpu-boot` / `webgpu-no-glslang` and the WGSL backbox test do not run (skipped
  here; `WEBGPU_CI=1` makes them failures in CI). The software-GL tier shots above show LOW (FXAA) and MEDIUM / HIGH (MSAA).
- `tests/mobile-touch-smoke.spec.ts` needs the Playwright-pinned Chromium (`Browser.setWindowBounds`).
- Zone intro videos (`videos/zones/*.mp4`) are referenced but not shipped: #599.
