# Pachinball

A Babylon.js scene backed by physics, showcasing a pachinko/pinball hybrid with WebGPU-first rendering.

## Stack
- Vite (vanilla TypeScript template)
- Babylon.js (core)
- Physics: in-house C++ engine (`native/` + `src/wasm/`) compiled to WASM for both the table and adventure tracks — by default in-process (`wasm-owner`), the only mode whose runs replay step-exactly and verify for the leaderboard; a Dedicated Worker (`wasm-worker`) is opt-in with `?physics=wasm-worker`. Rapier 3D WASM (`@dimforge/rapier3d-compat`) is loaded lazily only for the explicit `rapier` / `wasm-mirror` modes and the missing-bundle degrade path (`src/config/physics.ts`)

## Getting Started

```powershell
npm install
npm run dev
```

Open http://localhost:5173/. Use **1** / **0** for the flippers, hold **Space** or **Enter** to charge and release the plunger, and press **R** to reset the ball.

### Touch controls (mobile / narrow viewports)

On viewports ≤768px wide, on-screen controls appear at the bottom of the playfield:

| Control | Element | Action |
|---------|---------|--------|
| Left flipper | `#touch-left` | Hold to raise left flipper |
| Right flipper | `#touch-right` | Hold to raise right flipper |
| Plunger | `#touch-plunger` | Hold to charge, release to launch — also **starts the game** from the menu (unlocks audio) |
| Nudge | `#touch-nudge` | Tap to nudge the table |

Safe-area insets and `touch-action: manipulation` are applied for lower touch latency. Landscape short-height layouts reflow the center controls into a row.

### Mobile performance (#300)

- Mobile: at most **1.5×** CSS resolution + quality tier capped at **MEDIUM** (LOW when `deviceMemory ≤ 4` or Save-Data).
- **SSAO / SSR / motion blur** run only on **HIGH** (desktop). Mid-tier phones get bloom, image processing and sharpen.
- On a slow device the graphics governor lowers resolution, then shadows, then the tier, and raises them again when there is room (`docs/ENGINE_BOOTSTRAP.md`). Pause menu → Graphics quality sets the ceiling; *Auto* is the default.
- **Reduced motion** still disables heavy PP, shake, and strobe — it wins over tier.
- **Haptics**: Pause menu toggle; uses `navigator.vibrate` when available (silent no-op on iOS Safari). Fullscreen is requested on Start when the Fullscreen API exists (often unavailable on iOS).
- Manual check: mid-tier Android table mode should hold **≥45 fps** with defaults; flipper touch should feel within **~2 frames**.

Playwright: `npx playwright test --project=mobile-chrome` (Pixel 7 viewport smoke).

## Continuous Integration

Every pull request and push to `main` is checked by GitHub Actions (`.github/workflows/ci.yml`; physics changes are additionally checked by `.github/workflows/native-physics.yml`, which runs the Catch2 suite, `npm run check:compile-db` and `npm run check:wasm-docs`):
`npm run typecheck:compare` (TypeScript 7 + 6), `npm run lint`, `npx vitest run`, and `npx vite build`. **Keep PRs green.** A
blocking Playwright smoke job (desktop + mobile, plus a no-WASM physics-degrade check) also
runs against a live dev server — a red e2e blocks merges. CI builds the bundle
with `vite build` (not `npm run build`) so the Emscripten/WASM step is skipped on the runner —
the physics-engine flag falls back to Rapier when the C++ bundle is absent. A red check only blocks
a merge if branch protection requires it; [docs/TESTING.md](docs/TESTING.md#required-checks-repository-owners-setting)
lists the checks to require, and the rule `deploy.yml` applies before it ships.

## C++ physics: editor setup (clangd)

`npm run compile-db` configures `native/build-native` with an explicit
`-DCMAKE_BUILD_TYPE=Debug` and writes `compile_commands.json` there — configure only, no
Catch2 build (`npm run test:native` runs it first). `npm run check:compile-db` verifies
every TU is present with a single `-O` level. The root `.clangd`
points clangd at that directory and **nowhere else** — do not copy the Emscripten database
from `native/build/` to the repo root or to `native/`; clangd cannot parse `em++` command
lines and a stale emcc dump silently omits newer sources.

## Campaign Mode

The recommended progression path is the alternating A/B campaign system (`EXTENDED_MAP` <-> `STATIONARY_TABLE`) driven by `AdventureTrackProgression` + `AdventureProgressionSupervisor`. See `docs/ADVENTURE_CAMPAIGN.md`.

To play it, pick **Campaign** in the start screen's Mode select, or open the **Stage Map** (start screen, the in-play **Campaign** button, or **L**) and click a reached stage. **H** enters the current stage during a game.

## Renderer: WebGPU vs WebGL2

The game runs WebGPU-first with an automatic WebGL fallback, but you can force WebGL2 — handy for visual debugging, Playwright, and CI where WebGPU output isn't easily inspectable.

Ways to select a renderer (checked in this order):
1. URL param: `http://localhost:5173/?renderer=webgl2` (or `?renderer=webgpu`)
2. `window.DEBUG_RENDERER = 'webgl2'` set before the page loads
3. Settings → Developer → **Renderer** dropdown (persists via `localStorage`, reloads the page)
4. Default: `auto` (WebGPU first, WebGL fallback)

The Developer settings panel (visible in dev builds or with a debug query param) also has two debug overlays, available in either renderer:
- **Wireframe Mode** — toggles `scene.forceWireframe`
- **Physics Debug Draw** — overlays the exported C++ colliders in the owner modes (`wasm-owner` / `wasm-worker`, the default), and Rapier's collider/joint wireframes via `world.debugRender()` only in the Rapier modes

See `AGENTS.md` for implementation details and WebGL2 ↔ WebGPU porting notes.

## Deployment

Production deploy is a two-step local workflow:

```bash
npm run build
cp .env.deploy.example .env.deploy   # first time only
# Edit .env.deploy and set DEPLOY_TOKEN (from VPS env)
python3 deploy.py
```

Dry-run without uploading:

```bash
python3 deploy.py --list-only
```

`deploy.py` contains no secrets. Required config is read from `.env.deploy` (gitignored) or
shell environment variables. See `.env.deploy.example` for all supported keys.
