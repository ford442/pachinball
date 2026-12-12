# State of the App: Release 3/5 (#577)

Staging: <https://test.1ink.us/pachinball-staging/index.html>
Build served and tested: `8e49a8a3738d77af8ba1ad925e8e06d498031096`
(`build-info.json`: `buildId` `8e49a8a3738d`, `wasmSha256` `1965ebf4…7e2012`).
Built from a clean clone of that commit with `npm ci && npm run build` (exit 0; `check:bundle` and `check:dist-wasm` pass).
The commits after it (`8569112`, then the one that adds this folder) change only `scripts/state-of-app-grid.mjs` and
`docs/state-of-app/`; nothing under `src/` or `tests/`.

| File | What |
|------|------|
| `grid.png` | Every viewport (9, portrait + landscape; menu with the classic cabinet, play with neo), all four cabinet presets at 390×844 and 1366×768, the LOW / MEDIUM / HIGH tiers, loading / boot-failure / offline-leaderboard / name-entry / game-over states |
| `before-after.png` | The same captures from the build before #577 next to the staging build (no before shot exists for the tiers or presets) |
| `grid-report.json` | 18 sessions, 39 captures: console messages, page errors, failed requests; `summary` has all three empty (the deliberate boot-failure and offline sessions are excluded from the counts) |
| `boot-report.json` | `scripts/state-of-app.mjs`: desktop + Pixel 7 boot, console (warnings only: no WebGPU adapter, software-GL stall notes, auto quality drop), page errors 0, failed requests 0, `build-info.json` |
| `desktop-*.png`, `mobile-*.png` | menu and in-play shots from that script |
| `smoke-prod-staging.log` | Release 2/5 production smoke (`smoke-prod.spec.ts`, chromium + mobile-chrome): 2 passed |
| `visual-audit-staging.log` | `playwright.visual.config.ts` against staging: 22 passed, 1 skipped (WGSL ≡ GLSL, needs a WebGPU adapter) |
| `verify-live.log` | `scripts/verify-live.mjs` against the staging page: ok |

## How it was captured

The sandbox that ran these tests loses roughly 17 % of its requests to `test.1ink.us` (connection drops and 502 / 429; the
production site too), and a boot that loses one lazy chunk stalls on "Loading cabinet…" until the 30 s watchdog banner. The
test runs therefore went through a ~60-line local relay that **fetches every response live from the staging origin**,
retries a dropped or 429 / 5xx response, and forwards status, headers and body unchanged. The bytes under test are staging's:
`verify-live` and an md5 comparison of `index.html`, `sw.js` and `build-info.json` against the clean clone's `dist/` passed
directly against the host. A run from CI's network needs no relay: `deploy-staging.yml` runs the same smoke, audit and
capture against `STAGING_URL`.

## Not verified here

- WebGPU / WGSL parity and the HIGH-only SSAO / SSR / motion-blur look: the sandbox's software WebGPU device is lost as soon as
  a canvas presents (also on a local preview), so `webgpu-boot`, `webgpu-no-glslang` and the WGSL backbox test do not run
  (`WEBGPU_CI=1` makes them failures in CI). The tier shots are software GL.
- `tests/mobile-touch-smoke.spec.ts` needs the Playwright-pinned Chromium (`Browser.setWindowBounds`).
- Zone intro videos (`videos/zones/*.mp4`) are referenced but not shipped: #599. They remain the only non-2xx response in a
  smoke run (a redirect, not counted as a failed request by the spec).
