# AGENTS.md

## 1. Project Overview

**Pachinball** (marketed as *Nexus Cascade*) is a browser-based hybrid arcade game that fuses:
- **Pinball mechanics** — flippers, bumpers, slingshots
- **Pachinko physics** — vertical pins, gravity-driven ball paths
- **Slot-machine meta-game** — backbox reels, jackpot states, fever modes
- **Adventure mode** — cinematic "holo-deck" tracks with dynamic obstacles and zone progression

### Technology Stack
- **Engine:** Babylon.js (`@babylonjs/core`)
- **Physics:** in-house C++ engine compiled to WASM (`native/`, production `wasm-owner`); Rapier 3D WASM (`@dimforge/rapier3d-compat`) only as the lazily loaded dev/degrade path
- **Language:** TypeScript (ES2022, strict mode)
- **Build Tool:** Vite
- **Shaders:** WGSL (WebGPU) with Canvas2D fallback; custom GLSL-style pixel shaders (scanline, lcd-table)
- **Testing:** Vitest (unit) + Playwright (`@playwright/test`, E2E + headless replay verification)
- **Backend:** Supabase live arcade service (`supabase/`) for leaderboard, replays, challenges and cloud saves; `storage.noahcohn.com` stays the asset CDN
- **Linting:** ESLint 9 with `typescript-eslint`

### Rendering Pipeline
- **WebGPU-first:** `EngineFactory.CreateAsync` attempts WebGPU; falls back to WebGL automatically.
- **Post-processing:** a Frame Graph of nodes chosen from the WebGPU tier (`src/game/scene-frame-graph.ts`, `docs/FRAME_GRAPH.md`): bloom, image processing (the node a strict adapter leaves out), sharpen, FXAA, and HIGH-only SSAO / SSR / motion blur. The backbox CRT and jackpot are passes on the backbox composite, not on the camera.
- **Shadows:** Blur exponential shadow maps with tuned bias/normal bias.
- **Renderer toggle:** `src/renderers/renderer-selector.ts` lets you force WebGL2 instead of WebGPU. Priority: `?renderer=webgl2|webgpu` URL param → `window.DEBUG_RENDERER` → `localStorage['pachinball-renderer']` → auto (WebGPU-first). Also exposed as a "Renderer" dropdown in the Developer settings panel (changing it reloads the page). The active backend is tagged on `<canvas data-renderer="webgpu|webgl2">` and `window.currentRenderer` for Playwright.
- **Engine bootstrap:** `src/main.ts` + `src/engine/` centralize Babylon options (`preserveDrawingBuffer`, `powerPreference`, hardware scaling, tab visibility, idle WASM warm-load). Full option matrix and benchmark procedure: [`docs/ENGINE_BOOTSTRAP.md`](docs/ENGINE_BOOTSTRAP.md).
- **Debug overlays (Developer settings):** "Wireframe Mode" sets `scene.forceWireframe`; "Physics Debug Draw" renders the exported C++ colliders (owner modes) or Rapier's `world.debugRender()` collider/joint lines (Rapier modes) via `src/game-elements/physics-debug-renderer.ts`. Both work in either renderer, but WebGL2 is recommended for inspecting them with Playwright/agents since WebGPU canvases aren't readable by current automation tooling.
- **WebGL2 ↔ WebGPU porting notes:** Gameplay, physics, materials, and post-processing are backend-agnostic (Babylon abstracts both). The one backend-specific area is `src/display/display-shader.ts`, which uses WGSL `ShaderMaterial`s for the backbox reels with a Canvas2D fallback — check `engine.getClassName() === 'WebGPUEngine'` (or `engine.isWebGPU`) before taking the WGSL path, as the existing display code does.
- **Babylon imports:** Always use deep paths (`@babylonjs/core/Meshes/mesh`, etc.) — never the `@babylonjs/core` barrel, which defeats tree-shaking. ESLint enforces this; `node scripts/codemod-babylon-deep-imports.mjs` rewrites barrel imports mechanically.

---

## 2. Build, Test & Development Commands

```bash
# Start local dev server (http://localhost:5173)
npm run dev

# Type-check + WASM build (skips without Emscripten) + Vite build (outputs to dist/, incl. dist/build-info.json)
npm run build

# After a build: dist/wasm must be byte-identical to public/wasm
npm run check:dist-wasm

# Lint the entire codebase
npm run lint

# Type-check only (TypeScript 7 native compiler, ~5 s; `typecheck:ts6` runs TS 6, `typecheck:compare` both)
npm run typecheck

# Preview the production build locally
npm run preview

# Run Playwright E2E tests
npx playwright test

# Run native C++ Catch2 physics tests.
# Configures with an explicit -DCMAKE_BUILD_TYPE=Debug and writes
# native/build-native/compile_commands.json, the ONLY compile DB clangd reads (root .clangd).
# Never copy native/build/compile_commands.json (Emscripten) to the repo root or native/.
npm run test:native

# Same suite at -O3 (native/build-release); the golden traces must match Debug.
npm run test:native:release

# Same suite under ASan + UBSan at -O1 (native/build-san); any sanitizer report fails.
npm run test:native:san

# clang-tidy (native/.clang-tidy) over native/src + native/fuzz; any diagnostic fails (after compile-db).
npm run lint:native

# libFuzzer targets under ASan + UBSan, 60 s each (clang + compiler-rt; `-- --seconds N`).
npm run fuzz

# Build C++ physics to WASM (requires Emscripten)
npm run build:wasm

# WASM bundle parity vs native C++ reference
npm run test:wasm-parity

# Microbench C++ WASM physics build flags (baseline vs SIMD vs LTO)
npm run bench:wasm-flags

# Golden replay tapes (tests/replays/*.json) in headless Chromium (after build:wasm).
# `-- --update` rewrites goldens for an intentional numeric change; record:replay re-records stale tapes.
npm run verify:replay

# The same goldens in Node, without Babylon or a browser (#528, docs/HEADLESS_REPLAY.md); ~2 s.
npm run verify:replay:node

# Replay-verifier service self-test (after npm run build)
npm run test:verifier

# Arcade DB: apply supabase/migrations locally and run pgTAP RLS tests
supabase db start && supabase test db
```

### Continuous Integration

`.github/workflows/ci.yml` gates every pull request and every push to `main`. The blocking
`check` job runs, in order: `npm ci` → `npm run typecheck:compare` (TS 7 and TS 6, diagnostics diffed) →
`npm run check:unknown-casts` → `npm run check:worklet` → `npm run lint` → `npx vitest run` → `npx vite build` → `npm run check:bundle`. **PRs must stay
green** — do not merge red. A second, also **blocking** `e2e` job runs the Playwright physics-degrade
spec (no `public/wasm`, `playwright.degrade.config.ts`) and the desktop + mobile smoke specs.

Notes:
- CI runs `npx vite build`, **not** `npm run build` — the latter chains `build:wasm`
  (Emscripten), which isn't installed on the default runner. The C++ WASM bundle is intentionally
  out of the main `check` job; the localStorage physics-engine flag falls back to Rapier when
  the bundle is absent.
- `.github/workflows/native-physics.yml` runs in full on every push to `main`; on PRs touching a covered
  path (`native/**`, `src/wasm/**`, …) it runs native Catch2, ASan/UBSan (fatal UBSan), and WASM build + parity jobs (requires Emscripten
  on runner), plus a blocking golden-replay-tapes job (`npm run verify:replay`, `verify:replay:node`
  + the verifier self-test on both runners) that also covers `src/game/physics/**`, `src/replay/**`,
  `src/sim/**` and `src/table/**`.
- `.github/workflows/arcade-db.yml` gates PRs touching `supabase/**` (migrations + pgTAP RLS tests).
- A red check blocks a merge only if branch protection requires it, and `deploy.yml` ships only a commit
  both workflows ran in full and passed: `docs/TESTING.md` "What blocks a merge, and a deploy".

---

## 3. Directory & Module Map

Every major subdirectory exposes a barrel file (`index.ts`). Import through the barrel rather than deep-path imports when possible. `src/style/` also has `index.css` as its CSS barrel; `index.ts` side-effect-imports it for TS entry points.

### Entry Points
- **`src/main.ts`** — Bootstrap. Creates the Babylon engine in parallel with the C++ physics WASM preload (`preloadPhysicsSystem()` in `src/game-elements/physics-preload.ts` — `main.ts` / `game.ts` never name Rapier; it is fetched only for the explicit `rapier` / `wasm-mirror` modes or the missing-bundle degrade), then instantiates and initializes `Game`.
- **`src/game.ts`** — Main orchestrator class. Coordinates all subsystems, scene setup, lighting, cameras, and the render loop. **Keep it lean; do not dump feature logic here.**
- **`src/config/`** — Pure configuration (no Babylon dependencies). Contains API bases, ball spawn weights, gameplay constants, effects feature flags, and backbox media paths.

### Core Logic Modules

#### `src/core/` — Kernel utilities (barrel: `src/core/index.ts`)
- **`event-bus.ts`** — Typed `EventBus` pub/sub kernel (#322). No Babylon imports.
- **`seeded-rng.ts`** — Deterministic RNG for spawn/scoring forks.
- **`asset-urls.ts`** — Asset URL resolution helpers.

#### `src/audio/` — Single Web Audio graph (barrel: `src/audio/index.ts`)
- **`audio-engine.ts`** — One `AudioContext` (`latencyHint: 'interactive'`). Buses: master, sfx, music, stem, hud. Debug: `getOwnedAudioContextCount()`.
- **`pachinko-voice` worklet** — `public/audio/pachinko-voice-processor.js`; bumper / peg / flipper / drain tails. Oscillator synth is fallback if the worklet fails to load.
- **`sound-system.ts`** — Samples, music stems, EventBus bindings. Do not create a second context here.
- Babylon `Engine.audioEngine` stays **off** (`engine-options.audioEngine: false`). Do not add Tone.js / Howler.

#### `src/engine/` — Babylon bootstrap (barrel: `src/engine/index.ts`)
- **`create-engine.ts`** — WebGPU-first engine creation with WebGL2 fallback.
- **`engine-options.ts`** — Hardware scaling, mobile quality hints, power preference.
- **`wasm-idle-preload.ts`** — Idle preload of the C++ physics WASM bundle.
- **`visibility-manager.ts`** — Tab visibility / render pause handling.

#### `src/wasm/` — C++ physics WASM loader (barrel: `src/wasm/index.ts`)
- **`PhysicsModule.ts`** — `WasmPhysicsEngine` wrapper around Emscripten embind exports.
- **`contact-buffer.ts`** / **`transform-buffer.ts`** — Packed HEAP buffer codecs.
- **`wasm-types.ts`** — TypeScript types for the WASM module surface.

#### `native/` — C++ physics engine
- **`src/PhysicsWorld.cpp`** — Body / collider API and handle ranges; **`src/PhysicsWorldStep.cpp`** — `step()` / `substep()`: integration, sleep, broadphase, solver loop. Keep each TU under 500 lines.
- **`src/KinematicBody.cpp`** — runtime `setBodyType` + kinematic rigid-body targets (a toy capturing a ball, #420). **`src/Cone.cpp`** — static cone (ball-trap funnels).
- **`src/bindings.cpp`** — Emscripten embind exports for the WASM module.
- **`tests/physics_world_test.cpp`** — Catch2 suite (`npm run test:native`).

#### `src/renderers/` — Renderer backend selection (barrel: `src/renderers/index.ts`)
- **`renderer-selector.ts`** — WebGPU vs WebGL2 preference (URL param, localStorage, dev override).

#### `src/game-elements/` — Low-level game systems
| File / Sub-module | Responsibility |
|-------------------|----------------|
| `physics.ts` | Physics world selection (the C++ owner's `WasmTableWorld` by default, or a lazily loaded Rapier world), fixed timestep, collision event queue. **Also defines `CollisionGroups` and `COLLISION_GROUP_PRESETS` used by both table and adventure. Adventure bodies MUST use `ADVENTURE_GROUP`.** |
| `types.ts` | Shared enums/interfaces: `GameState`, `DisplayState`, `PhysicsBinding`, `InputFrame`, ball types, slot machine types. |
| `ball-manager.ts` | Ball lifecycle: spawning, multiball, resetting, loss detection, gold-ball stack tracking. |
| `ball-animator.ts` | Squash-and-stretch visual effects for balls. |
| `input.ts` | Core keyboard/touch input, input buffering, latency tracking, plunger charge logic. |
| `settings.ts` | LocalStorage-backed settings (shake intensity, scanlines, audio). |
| `accessibility-config.ts` | **Safety-critical.** Detects `prefers-reduced-motion`, photosensitive mode, haptic preferences. |
| `haptics.ts` | Haptic feedback manager (vibration patterns). |
| `gamepad.ts` | Gamepad polling + vibration. |
| `map-system.ts` | Dynamic backend map fetching. |
| `leaderboard-system.ts` | Score submission + leaderboard UI. |
| `name-entry-dialog.ts` | High-score name entry UI. |
| `zone-trigger-system.ts` | AABB zone entry/exit detection. |
| `dynamic-scenarios.ts` | Scenario definitions for dynamic/fixed mode toggling. |
| `dynamic-world.ts` | Scrolling world generation for dynamic adventure mode. |
| `camera-controller.ts` | Camera modes, soft follow, framing zones. |
| `ball-stack-visual.ts` | Visual stack of reserve balls (gold-ball tracking). |
| `debug-hud.ts` | Development overlay for runtime state monitoring (FPS, physics, performance tier). |
| `src/objects/feeders/*-feeder.ts` (configs in `src/config/feeders/`) | Specialized table toys: `mag-spin-feeder`, `nano-loom-feeder`, `prism-core-feeder`, `gauss-cannon-feeder`, `quantum-tunnel-feeder`. Every toy that holds a ball (feeders, traps, BallManager's hologram catch) captures / steers / releases it through `CapturedBall` (`src/core/captured-ball.ts`) — never `setBodyType` directly. On the C++ owner path MagSpin's well is an axis-pull force field (`WasmTableWorld.createAxisPullField` → `addAxisPullField`), not the Rapier-era bowl, which only a Rapier / `wasm-mirror` world still builds. |

#### `src/game/` — High-level managers (barrel: `src/game/index.ts`)
| File | Responsibility |
|------|----------------|
| `game-state.ts` | `GameStateManager` — state transitions (MENU → PLAYING → PAUSED → GAME_OVER). |
| `game-input.ts` | `GameInputManager` — wraps `InputHandler` and adds game-level shortcuts (map switch, cabinet cycle, level select, etc.). |
| `game-maps.ts` | `TableMapManager` — LCD table map switching, shader registration. |
| `game-cabinet.ts` | `CabinetManager` — cabinet preset cycling (classic, neo, vertical, wide). |
| `game-ui.ts` | `GameUIManager` — HUD popups, messages, toast notifications. |
| `game-adventure.ts` | `AdventureManager` — orchestrates adventure mode start/stop, zone callbacks, score awards. |

#### `src/game/physics/` — Physics engine seam
| File | Responsibility |
|------|----------------|
| `physics-controller.ts` | Construction, `stepFixed` and the fixed-step pacer; routes to Rapier or WASM backends. |
| `sim-phase.ts` / `visual-phase.ts` | The scheduler's `sim` (`updateSim`) and `visuals` (`updateVisuals`) phases. |
| `step-gameplay.ts` | Per-fixed-step gameplay after the engine step: feeders, captures, stuck balls, combo / power-up windows, gates / traps / launchers, jackpot clock. |
| `nudge-tilt.ts` | Nudge, tilt warnings and the tilt penalty, on the sim clock. |
| `wasm-bridges.ts` | The mirror / owner WASM bridge and its rebuild (`rebuildHandleCaches`). |
| `replay-snapshot-sync.ts` | Frame-0 world snapshot: fingerprint on record, restore on playback. |
| `physics-event-routes.ts` | The EventBus routes the controller owns (effects, WASM contact batches, worker fallback). |
| `wasm-mirror.ts` | WASM mirrors ball+bumper subset; Rapier stays authoritative and its bodies remain handles. |
| `wasm-owner.ts` | WASM owns balls, the table scope, flipper hinges and adventure tracks; bodies are `WasmBody`s keyed on WASM public ids (no Rapier). |
| `collision-dispatch.ts` | Handle-space collision routing to scoring handlers. |
| `scoring-bridge.ts` | Points, combos, and effect triggers from collision events. |

#### `src/display/` — Backbox display system (barrel: `src/display/index.ts`)
Replaces the old monolithic `display.ts`.
- **`display-core.ts`** — Main `DisplaySystem` class: the state machine and the public API. The backbox Frame Graph lifecycle (`display-backbox-graph.ts`), the lazy character take (`display-character-take.ts`), the drain / temporary-text / bonus-tally LCD state (`display-lcd-text.ts`) and a state's layer visibility + lighting (`display-state-presentation.ts`) live beside it.
- **`display-reels.ts`** — Slot-machine reel animation (Canvas2D fallback).
- **`display-shader.ts`** — WGSL shader reel layer (WebGPU path).
- **`display-video.ts`** — HTMLVideoElement layer for attract/jackpot/fever/reach/adventure clips.
- **`display-image.ts`** — Static image display layer for the backbox.
- **`display-types.ts`** — Enums, interfaces and default config (`DisplayState`, `DisplayMode`, `DEFAULT_DISPLAY_CONFIG`, CRT presets).

#### `src/effects/` — Visual effects (barrel: `src/effects/index.ts`)
- **`effects-core.ts`** — `EffectsSystem`: bloom spikes, screen shake, jackpot sequences. Shares `AudioEngine` for stingers (`playVoice` / hud bus) — does **not** create an `AudioContext`.
- **`effects-particles.ts`** — Shard burst particle systems.
- **`effects-lighting.ts`** — Environment color shifts, light animations.
- **`effects-camera.ts`** — Camera shake, trauma/decay logic.
- **`effects-types.ts`** — Effect types and interfaces (`EffectType`, `ParticleConfig`, `ScreenShakeConfig`).

#### `src/objects/` — Scene object builders (barrel: `src/objects/index.ts`)
- **`object-core.ts`** — `GameObjects` class: ground, table bounds, slingshots, targets.
- **`object-flippers.ts`** — Flipper mesh + rigid body construction.
- **`object-bumpers.ts`** — Bumper geometry, holograms, collision bodies.
- **`object-walls.ts`** — Wall and lane-guide builders.
- **`object-rails.ts`** — Rail and ramp builders.
- **`object-pachinko.ts`** — Pachinko pin field generation.
- **`object-decoration.ts`** — Cabinet trim, LEDs, decorative meshes.
- **`object-types.ts`** — Types and interfaces for game objects (FlipperConfig, BumperConfig, WallConfig, etc.). |

#### `src/materials/` — Unified PBR Material System (barrel: `src/materials/index.ts`)
`MaterialLibrary` is a singleton (created via `getMaterialLibrary(scene)`). It delegates to:
- **`material-core.ts`** — Base class, texture loading, quality-tier detection.
- **`material-ball.ts`** — Chrome, gold-plated, solid-gold ball materials.
- **`material-metallic.ts`** — Chrome, brushed metal, carbon fiber, pin, rail materials.
- **`material-interactive.ts`** — Neon bumpers, flippers, slingshots, energy beams, holograms.
- **`material-structural.ts`** — Cabinet wood, plastic, playfield, LCD table materials.

#### `src/shaders/` — Shader code
- **`numberScroll.ts`** / **`jackpotOverlay.ts`** — WGSL shaders for WebGPU reel rendering.
- **`scanline.ts`** — Custom pixel shader for CRT scanlines.
- **`lcd-table.ts`** — Custom pixel shader for LCD table-surface maps (registers maps like *neon-helix*, *cyber-core*, etc.).
- **`crt-effect.ts`** — Retro CRT monitor effect shader (curvature, chromatic aberration, vignette, phosphor glow).
- **`index.ts`** — Shader barrel file.

#### `src/adventure/` — Adventure mode tracks (barrel: `src/adventure/index.ts`)
- **`adventure-mode.ts`** — Main adventure orchestrator. **Start/end lifecycle MUST disable/enable table physics. Zone state MUST be reset in `end()`.**
- **`track-builder.ts`** — Track construction base class; `trackBuilderApi()` hands TS track modules and the JSON compiler the typed **`TrackBuilderApi`** (`track-builder-api.ts`: `addStraightRamp`, `addCurvedRamp`, materials, `emitCollider`, …). Track modules never cast into `TrackBuilder` (`npm run check:unknown-casts`).
- **`camera-presets.ts`** — Cinematic camera angles.
- **`adventure-types.ts`** — **Single source of truth** for `AdventureTrackType` and adventure interfaces.
- **`portal-routing.ts`** — Track start anchors and `isAdventureTrackType()` guard.
- **`adventure-state.ts`** — **Legacy** level-select UI + cosmetic rewards only. Campaign truth is `AdventureTrackProgression` + supervisor.
- **`adventure-track-progression.ts`** — `TRACK_CATALOG`, `AdventureTrackProgression` — campaign spine metadata.
- **`adventure-progression-supervisor.ts`** — Portal lifecycle + campaign state machine.
- **`zone-registry.ts`** — Per-track theming / story / music metadata for adventure zones.
- **`campaign-cloud-sync.ts`** — Cloud campaign save via the arcade `put-save` function.
- **`track-data/*.json`** — Every adventure track, as declarative JSON (the TS track modules were converted in #505 §A); compiled by `track-compiler.ts` + `track-elements.ts` — see [`docs/TRACK_SCHEMA.md`](docs/TRACK_SCHEMA.md).
- **`ui/campaign-map.ts`** — Campaign stage map overlay (L / Levels / start-screen Stage Map), dynamically imported. Layout comes from the pure `ui/campaign-map-model.ts` (spine + branches derived from `unlockedBy`).

**Do not recreate legacy builders.** All new track geometry goes in `src/adventure/track-data/` as JSON. The barrel also re-exports `TRACK_CATALOG` and `AdventureTrackProgression` from `adventure-track-progression.ts`.

Campaign progression reference: `docs/ADVENTURE_CAMPAIGN.md` (A/B alternation + portal loop).  
Campaign truth is `AdventureTrackProgression` + `AdventureProgressionSupervisor`; `AdventureState` is legacy free-form progress / cosmetic rewards only.

#### `src/replay/` — Replays, challenges, ghosts (barrel: `src/replay/index.ts`)
- **`replay-recorder.ts`** / **`replay-runner.ts`** — One tape frame per fixed physics step; a tape carries a frame-0 C++ snapshot, its table (map or cascade seed) and build id. Only `wasm-owner` tapes replay step-exactly.
- **`replay-snapshot.ts`** — C++ world snapshot/restore for tapes.
- **`challenge-v2.ts`** / **`challenge-system.ts`** — Challenge links; **`ghost-race.ts`** / **`ghost-ball-renderer.ts`** — verified race ghost.

#### `src/arcade/` + `supabase/` + `services/replay-verifier/` — Live arcade service
- **`src/arcade/arcade-api.ts`** — Client (anonymous Supabase Auth players, offline queue); endpoint/key in `src/config/arcade.ts`. Dev servers and Playwright stay offline unless `VITE_ARCADE_URL` is set.
- **`supabase/`** — `migrations/` (schema, RLS, grants), `tests/database/` (pgTAP), `functions/` (Edge Functions: `submit-score`, `submit-replay`, `create-challenge`, `put-save`).
- **`services/replay-verifier/`** — Node + headless Chromium service on the storage host: claims pending scores, replays the tape on the prod build, records verified/rejected. Shares `scripts/lib/replay-harness.mjs` with `npm run verify:replay`.
- Contract: [`docs/API_CONTRACT.md`](docs/API_CONTRACT.md) + `docs/api/arcade.openapi.yaml`; `tests/arcade-contract.test.ts` fails if the client drifts.

#### `src/cabinet/` — Cabinet presets (barrel: `src/cabinet/index.ts`)
- **`cabinet-builder.ts`** — Factory / orchestrator (async `loadCabinetPreset`; classic may load glTF).
- **`cabinet-gltf-loader.ts`** — `@babylonjs/loaders` glTF load, LOD pick by `QualityTier`, optional insert hook.
- **`cabinet-classic.ts`** / **`cabinet-neo.ts`** / **`cabinet-vertical.ts`** / **`cabinet-wide.ts`** — Individual preset geometries (procedural fallback).
- **`cabinet-types.ts`** — Shared type definitions (`CabinetType`, `CabinetPreset`, optional `gltf` URLs).
- **Art pipeline:** Blender → glTF → `public/models/cabinet/`. See [`docs/CABINET_GLTF.md`](docs/CABINET_GLTF.md). Collision remains code-authored (playfield walls); do not auto-mesh-collide cabinet art.

---

## 4. Architecture Principles

### 4.1 Strict Modularity — No Monolith Creep
`game.ts` is intentionally the orchestrator, **not** the dumping ground. When adding a feature:
1. Identify the correct module (display, effects, objects, materials, adventure, etc.).
2. Implement the feature there.
3. Expose a clean public API (class or function).
4. Wire it into `game.ts` with a minimal call.

**Bad:** Adding 50 lines of bumper logic directly into `game.ts`.  
**Good:** Extending `object-bumpers.ts` or `effects-particles.ts`, then calling it from `game.ts`.

### 4.2 Physics — Engine Selection
Gameplay physics never uses Babylon's built-in collision engine. The active backend is selected at runtime (`src/config/`):

| Mode | When | Source |
|------|------|--------|
| `wasm-worker` | Opt-in only (`?physics=wasm-worker` or the localStorage flag): as `wasm-owner`, C++ world in a Dedicated Worker; falls back to `wasm-owner` if the worker fails to start. Its runs cannot be verified (results arrive a frame late) | `src/wasm/physics-worker-client.ts` + `src/wasm/physics-worker-boot.ts` |
| `wasm-owner` | Default on every page (`WASM_PHYSICS.defaultEngine` in `src/config/physics.ts`); the only verifiable mode. C++ owns balls, the table scope, flipper hinges and adventure tracks in-process; Rapier is never loaded | `src/game/physics/wasm-owner.ts` + `src/wasm/wasm-table-world.ts` + `native/` |
| `wasm-mirror` | Dev parity; WASM mirrors ball+bumper subset on Rapier bodies | `src/game/physics/wasm-mirror.ts` |
| `rapier` | Explicit override, and the fail-closed degrade when the C++ bundle is missing | `@dimforge/rapier3d-compat` via `loadRapier()` / `PhysicsSystem` |

- Author physics through `PhysicsApi` / `PhysicsWorldSink` / `PhysicsBody` (`src/core/physics-api.ts`), never Rapier values: builders receive `physics.getWorld()` / `physics.getPhysicsApi()`, which are the C++ owner's `WasmTableWorld` + `WASM_PHYSICS_API` or Rapier itself. `src/game-elements/rapier-loader.ts` is the only runtime import of Rapier (type-only imports are fine), and it must stay `@dimforge/rapier3d-compat` (not `@dimforge/rapier3d`).
- `PhysicsSystem` picks the world at `init()`. Gameplay runs in **whole fixed steps**: `FixedStepPacer` (`src/core/sim-clock.ts`, `FIXED_TIMESTEP = 1/60`) turns render frames into steps, and gameplay runs once per step. Anything affecting score, lives or the ball's path must read the sim clock, never `performance.now()` (see `docs/determinism-todo.md`); an intentional numeric change updates the golden tapes via `npm run verify:replay -- --update` in the same PR.
- Collision events are drained from `RAPIER.EventQueue` inside `PhysicsSystem.step()` when Rapier is active.
- The C++ engine (`npm run build:wasm`) is loaded via `src/wasm/PhysicsModule.ts`; parity is checked with `npm run test:wasm-parity`.
- **Never** use Babylon's built-in collision or physics engine for gameplay logic. Rapier is not loaded at all in `wasm-owner` / `wasm-worker` (`npm run check:bundle` fails if its chunk is precached or modulepreloaded).

### 4.3 Display System — Hybrid WebGPU / Canvas2D
- **Primary path:** WebGPU WGSL shaders (`display-shader.ts`) for slot reels and jackpot overlays.
- **Fallback path:** Standard Canvas2D textures (`display-reels.ts`) when WebGPU is unavailable.
- Backbox media hierarchy: **Video** > **Image** > **Procedural reels**.
- State-specific media paths (attract, jackpot, fever, reach, adventure) are configured in `src/config/` under `GameConfig.backbox`.

### 4.4 Config Purity
`src/config/` must **not** import Babylon.js. It contains:
- Numeric gameplay constants (gravity, flipper strength, ball radius).
- Color strings / feature flags (`EffectsConfig`).
- API/asset base URLs (`API_BASE`, `ASSET_BASE`) and the arcade endpoint (`src/config/arcade.ts`).
- Helper `apiFetch(url, schema)` with exponential backoff retry logic; the body is parsed with a Valibot schema (`src/schemas/`, docs/SCHEMAS.md), never cast.

### 4.5 Accessibility & Safety (CRITICAL)
`detectAccessibility()` reads system preferences and impacts:
- **Reduced motion** → disables camera shake, SSAO, depth of field, fog.
- **Photosensitive mode** → removes all flashing / strobe effects.
- **Haptics** → scales or disables vibration.

When adding any screen flash, shake, or rapid strobe, **always** gate it behind these flags.

- **Adventure camera transitions:** `applyCameraPresetTransition()` respects `reducedMotion` for instant cuts vs eased transitions. Accessibility config is set via `setAccessibilityConfig()` during init and pause. If adding new settings-change paths, always propagate to `AdventureMode`.

### 4.6 Quality Tiering
`detectQualityTier(engine)` returns a `QualityTier` (`LOW`, `MEDIUM`, `HIGH`, `ULTRA`).
- Used by `MaterialLibrary` to choose texture resolution / compression.
- Used by `PostProcessManager` to re-plan the scene post-process graph (sharpen, the HIGH-only nodes, bloom scale).

### 4.7 Adventure Mode Lifecycle (CRITICAL)

When the campaign loop (STATIONARY_TABLE ↔ EXTENDED_MAP) is involved, the following rules are **mandatory**:

1. **Table physics MUST be disabled when adventure mode starts.**
   - `gameObjects.setTableBodiesEnabled(false)` before `adventureMode.start()`
   - `gameObjects.setTableBodiesEnabled(true)` after `adventureMode.end()`
   - Visual mesh hiding via `setEnabled(false)` is NOT sufficient

2. **Call `rebuildHandleCaches()` after every mode/track transition.**
   - After `adventureMode.end()`
   - After `adventureMode.switchToTrack()`
   - After returning from pause if physics bodies changed

3. **Never cast `scene.activeCamera` to `ArcRotateCamera`.**
   - Table camera is `FreeCamera` (extends `TargetCamera`)
   - Adventure camera is `ArcRotateCamera`
   - Use base `Camera` type for cross-mode references
   - AdventureCinematicSystem MUST be wired to `followCamera`, not `tableCam`

4. **Input MUST be mode-gated.**
   - Flippers/plunger inputs must NOT fire during adventure mode
   - Check `adventureMode?.isActive()` in `GamePhysicsController.stepPhysics()`
   - Nudge can remain mode-agnostic
   - `C` key (camera follow toggle) must NOT override adventure camera

5. **Zone state must be fully reset on adventure end.**
   - `end()` MUST set `currentZone = null` and `previousZone = null`
   - Failure causes stale transition detection on re-entry

6. **Portal sensor handles must be unregistered on ALL deactivation paths.**
   - `deactivateExitPortal()` MUST emit `PORTAL_DEACTIVATED` with `{ handle, id }`
   - Handler in `src/game/init/register-adventure-events.ts` (the PORTAL_DEACTIVATED case) MUST call `unregisterClosedPortal()` (`src/game/portal-sensor-lifecycle.ts`), which drops both the dispatcher handle and the portal's zone
   - This covers `switchToTrack()`, `switchZone()`, `end()` and `activateExitPortal()` replacement paths (`tests/portal-deactivation-paths.test.ts`)
   - Portal entry is contact-driven (the C++ sensor's begin contact → `ZoneTriggerSystem` → `onPortalContact` → `enterExitPortal`); never sample a ball position for it

7. **Collision groups MUST separate table and adventure bodies.**
   - Adventure bodies use `ADVENTURE_GROUP` membership
   - Adventure bodies only filter `CollisionGroups.BALL`
   - Table bodies are unchanged (existing `COLLISION_GROUP_PRESETS`)
   - This prevents collision even if table bodies are accidentally left enabled

---

## 5. Code Style & Conventions

### Visual Language System
The project uses a unified cyber/neon design system defined in `src/game-elements/visual-language.ts` and documented in `src/game-elements/VISUAL_LANGUAGE.md`.

**Always use these instead of hardcoding hex colors or random intensity values:**
```typescript
import { PALETTE, SURFACES, INTENSITY, STATE_COLORS, color, emissive, pulse } from './visual-language'

// Good
mat.emissiveColor = emissive(PALETTE.CYAN, INTENSITY.HIGH)

// Bad
mat.emissiveColor = Color3.FromHexString('#00aaff') // inconsistent
```

### TypeScript Strictness
- `strict: true`, `noUnusedLocals: true`, `noUnusedParameters: true`.
- Clean up unused imports and variables before finishing.
- Use `verbatimModuleSyntax: true` — prefer `import type` when only importing types.

### Barrel Files
Major modules export an `index.ts`. When consuming a sibling module, prefer the barrel import:
```typescript
// Good
import { PhysicsSystem, BallManager } from './game-elements'

// Acceptable for deep internal files
import { FlipperBuilder } from './objects/object-flippers'
```

### Singleton Management Pattern
Several systems use `getXxx()` / `resetXxx()` singleton helpers (e.g., `getMaterialLibrary(scene)`, `resetMaterialLibrary()`). This ensures:
- One instance per scene lifecycle
- Clean disposal on hot-reload / restart

---

## 6. Testing Strategy

- **Framework:** Playwright (`playwright.config.ts`) + Vitest (`vitest`)
- **Base URL:** `http://localhost:5173`
- **Projects:** `chromium` (Desktop Chrome) + `mobile-chrome` (Pixel 7, touch smoke); `playwright.degrade.config.ts` runs the no-WASM degrade spec
- **Dev server:** started automatically by the `webServer` block (port 5173, `--strictPort`; reuses a running server locally)
- **Replay goldens:** `tests/replays/*.json`, checked by `npm run verify:replay` (Chromium) and `npm run verify:replay:node` (Node, #528)
- **Test location:** `tests/`
- **E2E test:** `tests/verify_prism_core.spec.ts` — smoke test that boots the game, clicks **Start Game**, waits for scene init, and takes a verification screenshot.
- **Unit tests:** `tests/ball-manager.test.ts` — BallManager logic tests (Vitest).

**Workflow for adding tests:**
1. Write `.spec.ts` files in `tests/` for Playwright E2E tests.
2. Write `.test.ts` files in `tests/` for Vitest unit tests.
3. Run E2E tests with `npx playwright test`
4. Run unit tests with `npm test` (alias for `vitest run`).

---

## 7. Deployment

**Commands:**

```bash
npm run build
cp .env.deploy.example .env.deploy   # first time only; set DEPLOY_TOKEN
python3 deploy.py
python3 deploy.py --list-only        # dry-run: print transfer plan, no upload
```

**What it does:**
1. Assumes `dist/` already exists (run `npm run build` first if missing).
2. Zips `dist/` locally and uploads a single bundle to the Contabo deploy API.
3. The remote service extracts the archive over a persistent SFTP connection on the VPS.

**Configuration:** Copy `.env.deploy.example` to `.env.deploy` (gitignored) or export
`DEPLOY_TOKEN` in your shell. Optional overrides: `DEPLOY_BASE_URL`, `DEPLOY_PROJECT_NAME`,
`DEPLOY_BUILD_DIR`, `DEPLOY_TARGET_FOLDER`. The script fails closed with a clear error if
`DEPLOY_TOKEN` is missing.

---

## 8. Security Considerations

| File | Sensitivity | Guidance |
|------|-------------|----------|
| `.env.deploy` | **High** | Local deploy token. Gitignored; copy from `.env.deploy.example`. Never commit. |
| `.env.production` | **High** | Blocked from read access by security policy. Do not paste contents into chat. |
| `src/config/` | Medium | Exposes prod API base (`storage.noahcohn.com`), asset paths and the Supabase publishable key (public by design; RLS guards the data). Safe to reference, not to abuse. |

When making changes that touch authentication, API keys, or asset URLs, use `import.meta.env.VITE_API_URL` / `VITE_ASSET_URL` overrides rather than hardcoding new secrets.

---

## 9. Common Pitfalls

1. **Monolith Creep in `game.ts`**  
   Do not add large blocks of object creation or physics logic to `game.ts`. Use `src/objects/`, `src/game-elements/`, or `src/effects/` instead.

2. **Wrong Rapier Import**  
   Always import from `@dimforge/rapier3d-compat`. The native `@dimforge/rapier3d` package will break in the browser.

3. **Asset Loading Race Conditions**  
   Babylon loads meshes/textures asynchronously. Ensure assets are fully loaded before attaching Rapier rigid bodies.

4. **Hardcoding Colors / Intensities**  
   Use the Visual Language System (`PALETTE`, `INTENSITY`, `emissive()`). Hardcoded hex values create visual inconsistency.

5. **Ignoring Accessibility Flags**  
   Camera shake, flashing lights, and fog must respect `accessibility.reducedMotion` and `accessibility.photosensitiveMode`. Check these flags before enabling any intense visual effect.

6. **Forgetting Barrel Exports**  
   If you create a new public class/module, add it to the relevant `index.ts` so other parts of the codebase can import it cleanly.

7. **Disposing Physics World Improperly**  
   `PhysicsSystem.dispose()` calls `world.free()`. Make sure this happens on teardown to avoid WASM memory leaks.

8. **Forgetting to Disable Table Physics on Adventure Entry**  
   `setEnabled(false)` on meshes does NOT affect Rapier bodies. Always pair visual hiding with physics body disablement. Use `setTableBodiesEnabled(false)` or equivalent.

9. **Assuming `scene.activeCamera` is Always `ArcRotateCamera`**  
   The table uses `FreeCamera`. Never cast `activeCamera` to `ArcRotateCamera` without type guard. Use base `Camera` type for mode-agnostic code.

10. **Stale Portal Handles in `portalSensorHandleSet`**  
    Every path that deactivates a portal must unregister its handle (and its zone). Entry covers the happy path, but `switchToTrack()` and `activateExitPortal()` replacement also call `deactivateExitPortal()` — use the `PORTAL_DEACTIVATED` event pattern.

11. **Polling a ball position for a trigger zone**  
    Zones and exit portals are C++ sensor volumes; the engine sweeps balls against them and reports begin/end contacts (`docs/wasm-physics-engine.md` → Zone sensors). A TS `translation()` poll misses a ball that crosses a thin zone between frames, and on `wasm-worker` the pose is a frame late. Author new zones through `ZoneTriggerSystem.registerObstacleZone()`; debounce in `simClockSteps()`, never `performance.now()`; keep camera cuts and score rules in the callbacks, not in `native/`.

11. **`console.*` Vanishes in Production**  
    The prod build drops literal `console.*` calls (esbuild `drop`). Use `bootWarn` / `bootError` from `src/boot-log.ts` for boot-critical diagnostics.

---

## Cursor Cloud specific instructions

This is a Vite + TypeScript app. Its live arcade backend (Supabase) is not needed for local development — dev servers and Playwright stay offline unless `VITE_ARCADE_URL` is set. Dependencies (`npm install` + the Playwright Chromium browser) are refreshed automatically by the cloud update script.

Standard commands are in section 2 (`npm run dev`, `npm run build`, `npm run lint`, `npm test`, `npx playwright test`). Non-obvious caveats:

- **Dev server:** `npm run dev` serves on `http://localhost:5173`. `playwright.config.ts` has a `webServer` block that starts it automatically (and reuses one already running), so port 5173 must be free or already serving this app.
- **Tests:** `npm test` (Vitest, Node env, Babylon/Rapier mocked) needs no server. `*.spec.ts` files are Playwright E2E and use the dev server Playwright starts.
- **Renderer for automation:** WebGPU canvases can't be read by Playwright/computer-use tooling. Append `?renderer=webgl2` to the URL (e.g. `http://localhost:5173/?renderer=webgl2`) when driving the game from automation or capturing screenshots.
- **`npm run build` and WASM:** `build` runs `npm run typecheck && npm run build:wasm && vite build` (WASM first, so `dist/` ships and precaches the fresh bundle). The `build:wasm` step compiles the C++ physics engine (`native/`) via Emscripten and **gracefully skips with exit 0 when `emcc` is not installed** — so `npm run build` succeeds in this environment without Emscripten. Without the C++ bundle, gameplay physics degrades to Rapier WASM (bundled via npm, loaded lazily).
