# Render budget

Living record of where CPU frame time goes and what each render-perf change bought. It supersedes the
stale `docs/archive/LIGHTING_SHADOW_PP_AUDIT_REPORT.md` (2026-03) for performance questions.

Every number here comes from the opt-in harness below. **Nothing in CI gates on these numbers** —
SwiftShader timings are noisy; the harness is for before/after comparisons on one machine.

## How to measure

```bash
# 1. Record a labelled run (Chromium + SwiftShader, ?renderer=webgl2&debug=1&noopt=1, dev server started by Playwright)
PERF_LABEL=before PERF_TIERS=low,medium,high npm run perf:baseline

# 2. ...make the change, then record again
PERF_LABEL=after  PERF_TIERS=low,medium,high npm run perf:baseline

# 3. Paste the table below
npm run perf:compare -- before after
```

| Env var | Default | Meaning |
|---|---|---|
| `PERF_BASELINE` | — | must be `1` or the spec skips (set by `npm run perf:baseline`) |
| `PERF_LABEL` | `baseline` | prefix of `test-results/perf/<label>-<tier>-<state>.json` |
| `PERF_TIERS` | `medium` | comma list of `low,medium,high` (MEDIUM is the acceptance tier) |
| `PERF_STATES` | `menu,table,table3` | sampled in this order: `menu` first (`startGame()` leaves the menu for good), then `table` (one ball), then `table3` (two extra balls spawned on the same table) |
| `PERF_FRAMES` / `PERF_WARMUP` | `120` / `30` | measured / discarded frames per repeat and phase |
| `PERF_VIEWPORT` | `640x360` | browser viewport; small on purpose (see below) |
| `PERF_VERBOSE` | — | `1` logs frame progress every 10 s (spots a frame-rate collapse) |
| `PERF_REPEATS` | `3` | repeats are interleaved across tiers; the headline is the median of per-repeat medians |
| `PERF_ALLOC_FRAMES` | `600` | frames of the allocation probe run after each phase's timing sample; `0` skips it |
| `PERF_ALLOC_BUDGET_KB` | — | optional KB-allocated-per-frame budget; set, a phase over it fails the spec (soft assertion). Unset: report-only |

The nightly job (`nightly.yml`) runs 40 / 10 / 100 frames × 3 repeats, which fits its time limit; compare its reports with each other,
not with a run at the defaults. Each phase's JSON is rewritten after every repeat, so a run that is cut off leaves the repeats it finished
(`repeats.length` below `config.repeats`).

What is recorded per tier × state (`tests/helpers/perf.ts`):

- `frameTimeMs` — CPU time of one `Game.renderFrame()` (includes the physics step, which runs inside `scene.render()`).
- `physicsStepMs` — time inside `physicsController.stepPhysics` for that frame.
- **`renderTimeMs` = frame − physics.** This is the number render slices (A, B) can move; the 30 % target is defined on it.
- `SceneInstrumentation` splits: `activeMeshesEvalMs`, `rttRenderMs` (shadow map / mirror / any RTT), `drawPhaseMs`.
- Counts: `drawCalls`, `activeMeshes`, `meshes`, `materials`, `lights`, `textures`, shadow casters, and (#443)
  `materialsFrozen` (materials whose `isFrozen` is true, of `materials`), `shadowRendersPerFrame` / `mirrorRendersPerFrame`
  (how often the key-light shadow map / the mirror texture rendered during the measured frames — multiply by the frame rate for
  renders per second; under SwiftShader the wall-clock frame rate is meaningless, so the per-frame figure is the one to quote)
  and `refreezeCount` (`StaticSceneGate.refreezeCount`; `n/a` on commits before the gate exists).
- `env`: physics engine, renderer, quality tier, post-process tier, GPU string.
- `alloc` (#488 §5, `probeAllocations`): after the timed frames, `PERF_ALLOC_FRAMES` more frames bracketed by forced GCs
  (CDP `HeapProfiler.collectGarbage`). `allocatedPerFrameBytes` is what the hot path allocated per frame, garbage included
  (V8 sampling heap profiler with `includeObjectsCollectedByMajorGC/MinorGC`; sampled, so a few KB/frame is noise) and is
  the zero-allocation number; `heapDeltaPerFrameBytes` is what it *retained* (heap after GC minus heap after GC, from CDP
  `Runtime.getHeapUsage`) and catches leaks; `topAllocators` lists the 15 largest allocating call sites. The probe runs
  separately from the timed frames because the sampling profiler costs time. `perf:compare` shows `allocKBPerFrame` and
  `heapDeltaKBPerFrame`.

### Caveats

- **SwiftShader numbers are CPU-bound main-thread frame times, not fps.** Under SwiftShader the render loop runs at only
  ~0.3–1 fps (more at 640×360 than at 1280×720) because *software rasterisation* is the bottleneck. That wall-clock rate says
  nothing about how the game would run on a GPU, so never quote or compare it. The metric that matters is the ~35–55 ms
  main-thread time per `renderFrame()`, split into render vs physics, together with the mesh, draw-call and material counts.
  The small default viewport only makes a run take tens of minutes instead of hours; it does not change that metric.
- **The harness boots with `?noopt=1` and silences the sustained-jank handler; do the same for any ad-hoc measurement.**
  The game runs a Babylon `SceneOptimizer` (target 55 fps, `GameRenderer.setupSceneOptimizer`). Software GL runs at 1–3 fps, so
  within seconds the optimizer has switched shadows, post-processes, particles and render targets off, halved the resolution and
  shrunk textures: every run would be measuring a degraded scene with **no shadow pass** (0 shadow renders per frame) and the
  shadow / mirror / prepass work could not show up at all. The jank handler would likewise drop the quality tier mid-run.
- **Table states are sampled after the `StaticSceneGate` settles** (`waitForStaticScene`, ~60 rendered frames after Start while the
  fog eases to its in-play values). Sampling earlier measures a thawed scene, not the steady state a player sits in; the JSON
  records `gateState`, `activeListFrozen` and `settleFrames` so a run that never settled is visible.
- **Never compare runs with different `env.physicsEngine`.** CI/dev boxes without `public/wasm` fall back to
  main-thread Rapier, which dominates frame time and hides render changes. `perf:compare` warns on a mismatch.
- **Tier coverage.** LOW and MEDIUM are fully measurable in CI. HIGH under SwiftShader is "HIGH shadows/materials
  but no heavy post" (SSAO2/SSR/MotionBlur/DoF are forced off on software rendering). True HIGH is manual on a
  real GPU (DevTools Performance trace, plus the GPU-time HUD once `?gpuTiming=1` lands).
- A CDP `Profiler` self-time breakdown is the tie-breaker for "is this item worth shipping" (see the gate rule in the plan).
- **GPU time is not measured here, on purpose.** `timestamp-query` is not requested in `deviceDescriptor.requiredFeatures`: it is
  not universal (Safari / Metal) and a hard requirement fails device creation. `npm run perf:baseline` stays a CPU measure; what a
  render change buys on the GPU (shadow-map fill, blur passes, sampler count) still needs a real adapter and a DevTools trace.
- **WebGPU in CI is feasible.** `WEBGPU_CI=1 npx playwright test tests/webgpu-probe.spec.ts --project=chromium` passed on
  2026-10-09: headless Chromium with `--enable-unsafe-webgpu --enable-features=Vulkan --use-webgpu-adapter=swiftshader
  --use-angle=swiftshader --disable-vulkan-surface` (own browser launch, `channel: 'chromium'`) returns an adapter and device
  (`vendor: google`, `architecture: swiftshader`, `isFallbackAdapter: true`, `timestamp-query` available). The default
  Playwright project does **not** pass those flags, so WebGPU specs need a dedicated project with the full flag set
  (project-level `launchOptions.args` replace, not merge). `isFallbackAdapter: true` is also what the heavy-post
  software-rendering gate must key off on WebGPU.

## Targets

- Slices A + B together: ≥ 30 % lower median `renderTimeMs` at **MEDIUM**, menu and table scored separately.
  This is a hypothesis, not a promise — expected A+B gain is 10–25 %. Record the real number below; do not force
  items in to hit 30 %.

## Results

### PR0 baseline — MEDIUM, working tree before any render slice (2026-10-09)

Label `pr0-baseline`; Chromium + SwiftShader (CPU-bound main-thread timings, not fps), `?renderer=webgl2&debug=1`, 640×360 viewport, 3 repeats × 120 measured
frames (30 warm-up), physics engine `wasm-worker`, quality tier forced to `medium` (post-process tier `full`).
Working tree = `claude/441-residual-lifecycle-gaps` with uncommitted lifecycle work. Median of per-repeat medians (MAD).

| state | renderTimeMs | frameTimeMs | physicsStepMs | activeMeshesEvalMs | rttRenderMs | drawPhaseMs |
|---|---:|---:|---:|---:|---:|---:|
| menu | 35.06 (2.13) | 35.32 (2.45) | 0.22 | 10.87 (0.21) | 1.28 (0.19) | 21.17 (0.99) |
| table | 34.22 (0.45) | 45.09 (0.29) | 8.25 (0.43) | 9.90 (0.01) | 1.40 (0.03) | 21.02 (0.33) |

| state | drawCalls | activeMeshes / meshes | materials | lights | shadow casters |
|---|---:|---:|---:|---:|---:|
| menu | 614 | 667 / 790 | 257 | 26 | 32 |
| table | 607 | 656 / 790 | 259 | 26 | 32 |

What this says (indicative — one machine, SwiftShader; re-measure after each slice before acting on it):

- **The scene size is the solid finding:** ~790 meshes, ~610 draw calls and ~260 materials, far heavier than the issue's
  "~127 materials / ~300 pins". That is why thin-instanced pins and a static freeze are the right later slices.
- **Active-mesh evaluation is ~29–31 % of render time** (≈10 of ≈34–35 ms) in this 3-repeat run (an earlier single-repeat
  smoke showed 8.6 of 35 ms; treat that one as smoke only). It is above the plan's 20 % threshold for *considering* the opt-in
  `?freezeMeshes=1` experiment (A4), but that is a hypothesis, not a decision: re-measure after thin-instanced pins and the
  decor merge land, and decide from the profile then.
- The draw phase is ~61 % of render time, so draw-call count is the lever for slice A.
- Shadow/RTT passes are small on the CPU side (~1.3–1.4 ms), so expect little `renderTimeMs` movement from slice B's
  shadow work; its value is GPU cost and correctness.
- Run-to-run spread is small on `table` (MAD 0.45 ms) and larger on `menu` (MAD 2.13 ms; per-repeat medians 31.7 / 35.1 / 37.2),
  so treat sub-5 % differences on `menu` as noise.

### #443 slices A + B — MEDIUM, WebGL2 (2026-10-22)

Chromium + SwiftShader on a 4-core container, `?renderer=webgl2&debug=1&noopt=1`, 640×360, quality tier forced to `medium`,
3 repeats × 60 measured frames (20 warm-up) per commit, physics engine `rapier` (this container has no `public/wasm`, so physics
is main-thread Rapier — **not comparable with the `wasm-worker` PR0 baseline above**, nor across machines). One checkout per
commit, run one after the other; the values are the median of the per-repeat medians, with the MAD in brackets. Scene counts
(draws 613, active 666 / 790, 257 materials) match PR0 at the base commit, so the scene is the same. Differences under ~1.5 ms on
the menu are inside the run-to-run spread.

**Menu**

| commit | change | renderTimeMs (MAD) | Δ vs base | active-mesh eval ms | draw calls | active / total meshes | frozen / total materials | shadow renders per frame | refreezes |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `e8023f9` | base (before #443) | 15.7 (0.4) | — | 4.7 | 613 | 666 / 790 | 0 / 257 | 1.00 | n/a |
| `757d440` | B1+B5 one shadow technique per tier, dead RTTs gone | 15.7 (0.3) | 0% | 4.1 | 612 | 666 / 790 | 0 / 257 | 1.00 | n/a |
| `124f0ee` | B4 shared prepass (HIGH only; inert here) | 16.8 (0.9) | 7% | 4.8 | 612 | 666 / 790 | 0 / 257 | 1.00 | n/a |
| `8ce3b02` | B3 mirror list hygiene, refresh 2 | 17.5 (1.5) | 12% | 5.0 | 614 | 668 / 790 | 0 / 257 | 1.00 | n/a |
| `876aeb0` | A3 StaticSceneGate (hooks only, freezes nothing) | 16.7 (1.0) | 6% | 4.8 | 614 | 668 / 790 | 0 / 257 | 1.00 | 3 |
| `742680f` | A1 freeze unlit decor materials | 16.9 (1.4) | 8% | 5.1 | 612 | 666 / 790 | 22 / 257 | 1.00 | 3 |
| `acb6dea` | A2 decor merge + frozen active list + autoClear | 11.8 (0.4) | -25% | 0.0 | 651 | 716 / 773 | 12 / 247 | 1.00 | 1 |
| `8206c23` | A4a table pins as one thin-instance lattice | 12.4 (0.0) | -21% | 0.0 | 652 | 626 / 680 | 12 / 247 | 1.00 | 1 |
| `6391cfb` | A4b adventure pins as thin-instance lattices | 11.5 (0.5) | -27% | 0.0 | 652 | 626 / 680 | 12 / 247 | 1.00 | 1 |
| `7f7e7b3` | static-scene stack in its own chunk | 12.3 (0.3) | -22% | 0.0 | 652 | 626 / 680 | 12 / 247 | 1.00 | 1 |

**Table, idle (1 ball)**

| commit | change | renderTimeMs (MAD) | Δ vs base | active-mesh eval ms | draw calls | active / total meshes | frozen / total materials | shadow renders per frame | refreezes |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `e8023f9` | base (before #443) | 21.7 (0.3) | — | 5.5 | 607 | 656 / 790 | 0 / 259 | 1.00 | n/a |
| `757d440` | B1+B5 one shadow technique per tier, dead RTTs gone | 21.5 (0.7) | -1% | 5.4 | 607 | 657 / 790 | 0 / 259 | 1.00 | n/a |
| `124f0ee` | B4 shared prepass (HIGH only; inert here) | 21.8 (0.7) | 1% | 5.8 | 604 | 654 / 790 | 0 / 259 | 1.00 | n/a |
| `8ce3b02` | B3 mirror list hygiene, refresh 2 | 22.4 (0.4) | 4% | 6.4 | 603 | 653 / 790 | 0 / 259 | 1.00 | n/a |
| `876aeb0` | A3 StaticSceneGate (hooks only, freezes nothing) | 21.1 (1.3) | -3% | 4.6 | 604 | 654 / 790 | 0 / 259 | 1.00 | 4 |
| `742680f` | A1 freeze unlit decor materials | 21.2 (0.4) | -2% | 5.1 | 608 | 658 / 790 | 22 / 259 | 1.00 | 14 |
| `acb6dea` | A2 decor merge + frozen active list + autoClear | 15.9 (1.6) | -27% | 0.0 | 651 | 716 / 773 | 12 / 249 | 1.00 | 12 |
| `8206c23` | A4a table pins as one thin-instance lattice | 15.6 (0.4) | -28% | 0.0 | 652 | 626 / 680 | 12 / 249 | 1.00 | 12 |
| `6391cfb` | A4b adventure pins as thin-instance lattices | 16.3 (1.3) | -25% | 0.0 | 652 | 626 / 680 | 12 / 249 | 1.00 | 12 |
| `7f7e7b3` | static-scene stack in its own chunk | 15.9 (0.3) | -26% | 0.0 | 652 | 626 / 680 | 12 / 249 | 1.00 | 13 |

**Table, 3 balls**

| commit | change | renderTimeMs (MAD) | Δ vs base | active-mesh eval ms | draw calls | active / total meshes | frozen / total materials | shadow renders per frame | refreezes |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `e8023f9` | base (before #443) | 21.7 (2.9) | — | 5.3 | 607 | 656 / 790 | 0 / 262 | 1.00 | n/a |
| `757d440` | B1+B5 one shadow technique per tier, dead RTTs gone | 19.9 (1.5) | -8% | 5.3 | 607 | 657 / 790 | 0 / 262 | 1.00 | n/a |
| `124f0ee` | B4 shared prepass (HIGH only; inert here) | 21.0 (0.3) | -3% | 5.4 | 601 | 651 / 790 | 0 / 262 | 1.00 | n/a |
| `8ce3b02` | B3 mirror list hygiene, refresh 2 | 23.3 (3.0) | 7% | 5.7 | 603 | 653 / 790 | 0 / 262 | 1.00 | n/a |
| `876aeb0` | A3 StaticSceneGate (hooks only, freezes nothing) | 20.8 (0.5) | -4% | 5.4 | 603 | 653 / 790 | 0 / 262 | 1.00 | 7 |
| `742680f` | A1 freeze unlit decor materials | 22.9 (0.6) | 6% | 5.8 | 606 | 656 / 790 | 22 / 262 | 1.00 | 17 |
| `acb6dea` | A2 decor merge + frozen active list + autoClear | 13.8 (1.4) | -37% | 0.0 | 651 | 716 / 773 | 12 / 252 | 1.00 | 15 |
| `8206c23` | A4a table pins as one thin-instance lattice | 15.9 (0.5) | -27% | 0.0 | 652 | 626 / 680 | 12 / 252 | 1.00 | 15 |
| `6391cfb` | A4b adventure pins as thin-instance lattices | 14.7 (0.1) | -32% | 0.0 | 652 | 626 / 680 | 12 / 252 | 1.00 | 15 |
| `7f7e7b3` | static-scene stack in its own chunk | 16.1 (1.0) | -26% | 0.0 | 652 | 626 / 680 | 12 / 252 | 1.00 | 16 |

Replicate of the two ends (HEAD and base run again, same settings; pooled medians of all six repeat-medians):

| state | base `e8023f9` | `7f7e7b3` | Δ |
|---|---:|---:|---:|
| menu | 16.1 ms | 12.1 ms | **−25 %** |
| table, idle | 21.3 ms | 16.1 ms | **−25 %** |
| table, 3 balls | 21.0 ms | 16.2 ms | **−23 %** |

What this says:

- **A2's frozen active-mesh list is the entire CPU gain.** Active-mesh evaluation goes from 4.7–5.5 ms to 0 and render time drops
  by about the same amount (`acb6dea`). Nothing before it (B1, B3, B4, A3, A1) moves `renderTimeMs` outside the noise at MEDIUM,
  which is what those items are for: B1 and B4 act on HIGH (and heavy post is skipped on software GL), B3's mirror is never drawn
  (next point), A3 freezes nothing, and A1 freezes 12 of 247 materials (22 before the decor merge), too few to register here.
- **The mirror texture renders 0 times per frame at every commit, base included.** Babylon only renders a `MirrorTexture` that some
  active mesh's material references, and nothing here does. B3 keeps its render list from growing (asserted over 50 spawn/collect
  cycles and 3 cabinet swaps) and sets its refresh rate, but there is no mirror cost to save until a material uses it. Deleting the
  unused texture is the cleaner fix and is left as a decision (done in #484, below).
- **Shadow renders stay at 1.00 per frame**: B2 (static + dynamic generators) is not implemented in this PR (it landed with #484, below). The shadow pass costs
  ~0.8 ms of CPU per frame at MEDIUM here (`rttRenderMs`), so on this metric B2 can buy at most ~5 %; its case is GPU time.
- **Draw calls go up, 613 → 652 (+6 %).** A frozen list cannot depend on where the camera is aiming, so it is captured with frustum
  clipping off: off-screen meshes are submitted and clipped by the GPU. The freeze is declined when it would add more than 30 %
  (`MAX_OFFSCREEN_RATIO`); here it is 7 %. The draw phase grows by 0.2–0.8 ms against 5 ms of evaluation saved.
- **Thin-instanced pins do not reduce draw calls.** The per-pin `InstancedMesh`es were already one hardware-instanced draw per
  source mesh. What the lattice removes is ~93 scene nodes (773 → 680 meshes; the decor merge took 790 → 773) and everything
  per-node.
- `refreezes`: 1 on the menu; 11–16 over a table run (each ball spawn or collect and each fog settle thaws and refreezes once).
  The gate settles about 60 frames after Start and 1–2 frames on the menu.

### #484 — shadow split, mirror deleted, WebGPU canvas textures (2026-10-29)

Chromium + SwiftShader, `?renderer=webgl2&debug=1&noopt=1`, 640×360, physics `rapier` (no `public/wasm` in this container),
3 repeats × 60 measured frames (20 warm-up), MEDIUM and HIGH. `before` = `139f8f0`, `after` = this branch, both recorded with
this branch's harness (it reads `dynamicShadowGenerator` when present), one after the other on the same machine.
Median of per-repeat medians (MAD). Not comparable with the tables above (different machine, different frame count).

| tier/state | renderTimeMs before → after | drawPhaseMs before → after | rttRenderMs before → after | draws |
|---|---|---|---|---:|
| medium/menu | 21.5 (0.4) → 22.8 (0.7) | 14.9 → 16.9 | 0.87 → 0.86 | 647 → 646 |
| medium/table | 24.3 (1.1) → 26.4 (1.2) | 15.4 → 16.8 | 0.90 → 0.90 | 647 → 646 |
| medium/table3 | 23.7 (3.0) → 26.7 (0.2) | 15.3 → 16.8 | 0.87 → 0.78 | 647 → 646 |
| high/menu | 24.0 (0.4) → 26.7 (2.1) | 15.2 → 16.0 | 0.89 → 0.83 | 658 → 646 |
| high/table | 25.4 (0.1) → 25.6 (2.7) | 17.4 → 17.3 | 0.83 → 0.81 | 658 → 646 |
| high/table3 | 25.6 (0.0) → 25.2 (0.3) | 16.3 → 16.4 | 0.81 → 0.96 | 658 → 646 |

`npm run perf:compare` now shows the split (identical at every tier / state):

| metric | before | after |
|---|---:|---:|
| key-light shadow casters, static generator | 31 | 0 |
| static shadow map renders per frame | 1.00 | 0.00 |
| dynamic generator casters | 0 | 31 |
| dynamic shadow map renders per frame | 0 | 1.00 |
| MirrorTexture renders per frame | 0 | 0 (texture deleted) |

What this says:

- **The CPU number did not improve, and at MEDIUM it is 6–12 % worse on SwiftShader** (HIGH is inside the noise; per-repeat medians
  overlap: e.g. medium/table 24.3 / 23.2 / 26.5 before, 23.4 / 27.6 / 26.4 after). The shadow pass was always ~0.9 ms of CPU
  (`rttRenderMs` is unchanged), and SwiftShader rasterises on the CPU, so the extra work shows up in the draw phase: the playfield
  and flipper glow now sample two shadow maps under two lights instead of one. On a GPU the trade is the other way round (a
  2048² blurred ESM map is no longer re-rendered and re-blurred every frame), but that is exactly the number this harness cannot
  give; see the GPU-time note above.
- **The static map is empty by default.** Every one of the 31 casters moves: flippers, the ball, and the spinner / trap / launcher /
  gate assemblies. The glTF cabinet, walls, rails and pins were never casters and still are not. Only the procedural cabinet
  (the fallback build) registers static casters. The split is the mechanism for cheap static shadows, not yet a source of them.
- **Why twin lights.** Babylon keeps one shadow generator per light (per camera), so two generators on the key light replace each
  other. `ShadowRig` (`src/game/shadow-rig.ts`) puts them on `keyLightStatic` and `keyLightDynamic`, splits the key light's
  intensity between them (`DYNAMIC_LIGHT_SHARE`, 0.4) and lights only the receivers: the key light excludes them, the twins
  include only them. The receivers are `lcdGround` and `flipperGlow`, the only meshes with `receiveShadows`, so no other material
  pays for a second light or sampler. The twins follow the key light's colour, direction and intensity every frame (the track
  themes animate it).
- **Shadow strength changes.** Lights add, so a shadow keeps the *other* twin's share: static shadows keep 0.4 of the key light
  (were 0.3) and ball / flipper / obstacle shadows keep 0.6 (were 0.3). Ball shadows are visibly lighter than before. A 1000×640
  table screenshot, before vs after: mean absolute difference 1.0 / 255, 1.6 % of pixels above 24 (the animation differs between
  captures). `DYNAMIC_LIGHT_SHARE` in `src/game/shadow-config.ts` is the one knob if that is not acceptable.
- **The mirror is gone** (`MirrorTexture`, its refresh cadence, the render-list upkeep in `BallManager` and the cabinet builder,
  `mirrorSize*` / `mirrorTextureLevel` in config). It rendered 0 times at every commit. `tests/no-mirror-texture.test.ts` fails if
  `src/` mentions `MirrorTexture` again; the perf harness counts renders of any `MirrorTexture` in `scene.textures`.
- **WebGPU.** The `createDynamicTexture` throw did not reproduce on Babylon 9.30 (dev server or production build): with
  `--use-vulkan=swiftshader` the engine boots, builds `lcdGridTexture`, and gets through `scene_critical`. Without that flag the
  SwiftShader device is lost as soon as a canvas presents (see `docs/FRAME_GRAPH.md`), which is a different failure. Material
  canvas textures now go through `createCanvasTexture` (`src/materials/canvas-texture.ts`), which imports both engine extensions
  and names the engine if the method is still missing. `WEBGPU_CI=1 npx playwright test tests/webgpu-boot.spec.ts` covers it.
  A WebGPU HIGH row is still not recorded here.

### Answers to the issue's open questions

1. **PCF `QUALITY_MEDIUM` at 2048² on HIGH.** One constant (`COMMON.mapSize` in `src/game/shadow-config.ts`). A 1280×720 table
   screenshot at HIGH, base-equivalent (PCF `QUALITY_HIGH` on 4096²) against this branch (PCF `QUALITY_MEDIUM` on 2048²): mean
   absolute difference 1.4 / 255; the differing pixels sit on geometry edges (the camera re-aims between captures) and the debug
   HUD text, with no shadow-shaped difference. That is software-rendered at one size, not a substitute for a look on a real HIGH
   display; if a reviewer sees shimmer there, `mapSize: 4096` for the HIGH branch alone is a one-line change.
2. **≥ 30 % on SwiftShader.** Not reached: −25 / −25 / −23 % (menu / table / 3 balls) at MEDIUM with A + B as built, and the
   remaining 12–16 ms is the draw phase (~650 draws), which this PR does not reduce. These timings are main-thread JS plus GL command
   encoding, a fair CPU measure but not a GPU one, so the figure should be re-measured on real hardware rather than targeted.
   **WebGPU HIGH could not be recorded:** `?renderer=webgpu` on the SwiftShader adapter fails the `scene_critical` stage with
   `TypeError: engine.createDynamicTexture is not a function` (`StructuralMaterials.createLCDGridTexture`) — identically at the base
   commit, so it is not something this branch introduced. WebGL2 and WebGPU therefore need separate rows from a GPU machine.

### #524 — one material for transients, no stray `StandardMaterial` (2026-11-13)

`MaterialLibrary` owns the PBR set; ~70 `new StandardMaterial` calls still sat in feeders, effects, ball trails, the dynamic
world, decoration, the display layers and the room. Several built a material per burst. Now `new StandardMaterial` exists only
under `src/materials/` and `src/cabinet/` (ESLint `no-restricted-syntax`, plus `tests/standard-material-ownership.test.ts` as a
text scan), and nothing builds a material per spawn:

| what | before | after |
|---|---|---|
| shard burst (8 shards) | 8 materials + 8 meshes per burst | 8 instances of one `TransientField`, shared material |
| impact ring, ripple rings | a mesh + a material each, an `Animation` per ring | instances of two `TransientField`s |
| fever-trail quad | a mesh + a material per quad, every 0.05 s per ball | instances of one camera-facing `TransientField` |
| floating score number | plane + `DynamicTexture` + material per popup | ≤ 8 recycled slots, built on first use |
| per-ball ribbon trail | a material per ball spawn (never freed on `removeExtraBalls`) | `TrailMaterialPool`, handed back on removal |
| ball equator ring | a material per ball | one shared unlit material per scene |
| decoration (struts, nodes, wires, crystals, panels) | one material per mesh | one per distinct look (`getSharedMaterial`) |
| everything else (feeders, display, room, adventure, …) | `new StandardMaterial` at the call site | `createStandardMaterial` / `createUnlitMaterial` (same properties, same behaviour) |

How transients draw: every shard / ring / quad is an instance of a dynamic thin-instance buffer (`src/effects/transient-field.ts`)
on the one `transientUnlitMat` (white, unlit, alpha-blended, built at boot). Tint and fade are the per-instance RGBA
(`thinInstanceSetBuffer('color', …)`; Babylon multiplies the base colour by `instanceColor.rgb` and the alpha by `instanceColor.a`,
on both the GLSL and WGSL standard shaders). A field's **mesh** is built the first time it is shown and hidden while empty (a
thin-instanced mesh with zero instances draws one ordinary mesh); the **material** is not part of that, so a burst never creates
one. Billboard quads compose the camera-facing rotation on the CPU: the transpose of the view rotation, which is exactly what
`BILLBOARDMODE_ALL` applies. One look changes: shards and ripple rings were lit `StandardMaterial`s (emissive saturated, plus
diffuse / specular from the scene lights); they are unlit now, like the impact ring and the trail quads already were.

**Measured** (`PERF_LABEL=before|after PERF_TIERS=medium PERF_STATES=table,table3 PERF_REPEATS=3 PERF_FRAMES=40 PERF_WARMUP=10
PERF_ALLOC_FRAMES=150`; Chromium + SwiftShader, `?renderer=webgl2&debug=1&noopt=1`, 640×360, physics `rapier` (no `public/wasm` in
this container, so these numbers are not comparable with the `wasm-worker` PR0 table above), quality tier MEDIUM. `before` is a
pristine checkout of the base commit `515bf7b`, `after` is this branch; both recorded on an otherwise idle machine, one after
the other):

| state | materials before → after | meshes | draw calls | allocKB / frame (per-repeat) before → after |
|---|---|---:|---:|---|
| medium/table | **257 → 163** | 687 → 687 | 651 → 651 | 2917 / 2914 / 2896 → 2892 / 2900 / 2913 (median 2914 → 2900, −0.5 %) |
| medium/table3 | **260 → 166** | 687 → 687 | 651 → 651 | 2896 / 2899 / 2905 → 2888 / 2903 / 2898 (median 2899 → 2898, 0.0 %) |

`renderTimeMs` medians: table 19.36 → 19.54 ms, table3 17.22 → 16.06 ms. The per-repeat medians overlap (table before
21.8 / 18.9 / 19.4, after 18.8 / 21.3 / 19.5), so this is **no measurable change**, not a win; the point of the issue is the
material count and the per-burst allocations, not frame time. Draw calls, active meshes (623) and frozen materials (12) are
unchanged. The net saving (−94) is almost all decoration: wire strands, tech panels / nodes and holo crystals were one material per
mesh and are now one per distinct look (+1 for `transientUnlitMat`, +1 for the eager transition-flash material).

**A burst, in the real engine** (`tests/transient-materials.spec.ts`, WebGL2 under SwiftShader): one shard burst + impact ring +
heavy bumper impact + FEVER trails grows the scene from 257 to **283 materials on the base commit** (+26, and they are disposed a
second later); on this branch the scene stays at its boot count through the first burst, and a second burst builds no material
and no mesh. Per-frame fever-trail and shard updates write into pre-sized `Float32Array`s and allocate nothing while idle.

What this says:

- **An eager version cost allocation.** The first cut built the four field meshes (and the transition-flash quad) at boot: five
  extra scene meshes, and `allocKB/frame` came out ≈ +15 KB (+0.5 %) in *every* repeat (table 2924–2940 vs 2896–2917,
  table3 2912–2915 vs 2896–2905). Babylon does a little per mesh per frame even for a disabled mesh (see the next point), so
  idle meshes for effects most frames never draw are not free. Building the mesh on first use removed it (the table above); the
  transition flash keeps its material eager (entering FEVER must not create one) and its mesh lazy.
- **The dominant allocator is not materials.** The CDP sampling profile of an idle MEDIUM table is ≈ 2.1 MB / frame in
  `set shadowEnabled` plus ≈ 0.5 MB in `_markMeshesAsLightDirty`: Babylon's `Light.shadowEnabled` setter and the light-dirty
  marking it triggers over the scene's meshes. Nothing under `src/` writes `shadowEnabled` per frame (the one assignment is at
  light creation in `effects-cabinet.ts`), so the per-frame caller is inside Babylon (traced in #657, below: the backbox Frame Graph). The cost
  scales with the number of scene meshes, it is ~90 % of `allocKBPerFrame`, and it is the lead for the next zero-allocation
  pass; this change does not touch it.
- **Not recorded: WebGPU.** `?renderer=webgpu` on the software (SwiftShader) adapter boots with no shader errors on this branch
  but presents a black frame for the base commit as well, so it says nothing about the new path. The WGSL standard shader has the
  same `INSTANCESCOLOR` handling as the GLSL one (`instancesDeclaration` / `defaultFragmentAlpha`); a real-GPU look is still owed.
- A burst becomes visible when its field is first built (the new mesh thaws the static-scene gate immediately) or, afterwards,
  at the next `RenderStateWatcher` sample after the field is enabled: see `docs/STATIC_SCENE.md`.
- `removeExtraBalls` used to leave the extra balls' `TrailMesh` (and its material) behind; it now disposes them and returns the
  material to the pool.

### WebGPU boots at the full post-process tier (2026-12-29)

A 12-uniform-buffer adapter (nearly every WebGPU one) booted `bloom-only`; it now boots `full`, so it gained the
image-processing and sharpen passes (FXAA on LOW, and SSAO / SSR / motion blur with their geometry pass on HIGH).

GPU frame time is the engine's timestamp-query counter, 30 frames per config, median; two runs each, on the gameplay
view. **Chromium + SwiftShader on a 4-core container: this is software rasterisation, not a GPU.** It shows whether
the added passes are large next to the scene, not what a player's GPU will take. A real-GPU measurement is still owed.

| Quality | Before (`bloom-only`) | After (`full`) | What `full` adds |
| --- | --- | --- | --- |
| LOW | 258 / 261 ms (A/B, below) | 286 / 256 ms | image processing, FXAA |
| MEDIUM | 569 / 533 ms | 542 / 559 ms | image processing, sharpen |
| HIGH (one run each) | 566 ms | 774 ms | geometry pass, SSAO, SSR, motion blur, image processing, sharpen |

- **LOW and MEDIUM** differ by less than the run-to-run spread (about 10 %).
- **HIGH** costs about 200 ms more (+37 %): the geometry pass draws the scene a second time. Expect a real cost on a
  GPU too. The sustained-jank handler still drops HIGH to MEDIUM, which removes these nodes.
- **LOW "before" is an A/B on the new code** (`full` forced to `bloom-only` on the same page). The old code cannot be
  timed there: switching MEDIUM → LOW at runtime on WebGPU drew a black screen (Babylon 9.40 keeps a mismatched depth
  format when a target's MSAA sample count changes in place). The graph now allocates a new target instead. The
  sustained-jank handler makes that same switch, so a MEDIUM device that ran slow hit it.
- LOW is cheaper than MEDIUM mostly because it has no 4× MSAA.
- **The graph's own command buffer** (`FRAME_GRAPH.md`, "Limits we degrade") is two more `queue.submit` calls per frame
  on WebGPU: 0.085 ms each on the main thread (median of 242; p95 0.34 ms), same software setup. Not in the table
  above, which was taken before it. WebGL2 is unaffected.

Bundle (`npm run check:bundle`): entry chunk 218.66 → 218.85 KB gzip (budget 225), initial JS 254.33 → 254.51 KB
(budget 256).

### #657 — one light rig, no light-dirty sweeps, merged decoration (2026-12-29)

`PERF_TIERS=medium PERF_STATES=table PERF_FRAMES=40 PERF_WARMUP=10 PERF_ALLOC_FRAMES=150`; Chromium + SwiftShader,
`?renderer=webgl2&debug=1&noopt=1`, 640×360, physics `rapier` (no `public/wasm` in this container), MEDIUM, 4-core
container. Before = `7bec7f8`. Compare the rows with each other, not with the tables above.

| medium/table | lights | draws | meshes | allocKB / frame | renderTimeMs (MAD) |
|---|---:|---:|---:|---:|---:|
| before | 28 | 675 | 695 | 2219 | 51.0 (3.0) |
| no sweeps | 28 | 665 | 695 | 256 | 44.0 (4.3) |
| light rig + merged decoration | 9 | **296** | 316 | **202** | **28.8** (0.1) |

Allocation is down 91 %, draws 56 %, render time 44 %. "No sweeps" is 2 repeats, the others 3.

**The sweeps.** Babylon's object-renderer task switches `shadowEnabled` on every light off and on around each pass when
its shadows are disabled, and each write walks every scene mesh to mark its light defines dirty. The backbox Frame Graph has
seven such layers, so an idle table did about 60 sweeps (38,000 mesh visits) per frame. Creating lights with
`shadowEnabled = false`, as the issue proposed, skips most of it but not the shadow twins'. The layers and the HIGH tier's
geometry pass now override `_setLightsForShadow` to do nothing: what they draw takes no shadows. `tests/render-hygiene.spec.ts`
counts sweeps on an idle table and fails over 2 per frame.

**The rig.** Of the 28 lights, only the first few in creation order ever reached a pixel: a WebGL2 material bound 10 (or 4, if
it was created after the cabinet glTF loaded) and a WebGPU one at most 8, with a console warning. The LED strips, the
feeders' and cabinet's point lights and the ball light came later and lit nothing. `planLights` (`src/game/light-plan.ts`) now has
9 lights, at most 8 on any mesh, the same on both backends:

| | shadow receivers | everything else |
|---|---|---|
| MEDIUM / HIGH | key (static twin, dynamic twin), hemi, rim, bounce, ball, edge, under-cabinet | key, hemi, rim, bounce, ball, edge, under-cabinet |
| LOW | the same without under-cabinet | the same without under-cabinet |

- The room's second hemisphere (`ambientGlow`) is folded into `hemiLight`.
- Four edge lights with one colour and one intensity became one, at half the intensity.
- Strips, feeders and cabinet trim keep the emissive geometry they already had.

**Emissive or clustered?** Measured with 16 accent point lights in one `ClusteredLightContainer` (Babylon 9.40), created with the
rig, and the under-cabinet light off to free the slot the container takes. Median frame time on the playing table, one page load
per number, the two variants alternating:

| | rig + emissive | rig + clustered |
|---|---:|---:|
| WebGL2 | 186 / 184 / 184 ms | 284 / 284 / 269 ms |
| WebGPU | 811 / 792 ms | 1064 / 1070 ms |

Emissive was chosen. The container adds about 50 % to the frame on WebGL2 and 33 % on WebGPU (software rasterisation, which
exaggerates per-pixel work; a GPU measurement is still owed) for glows that were never visible before. On WebGL2 it also needs
float blending, which not every device has, so it could not be the same light list everywhere. If it is ever wanted: its WGSL shaders are native (no translator request), and it
has to exist before the first mesh. Added to a running table it raised uniform-buffer errors on both backends.

**What looks different.** Same view, animation and light values pinned, before against after, on LOW, MEDIUM and HIGH (WebGL2)
and MEDIUM (WebGPU):

- At idle there is no visible lighting difference: each colour channel's mean moves by at most 0.5 of 255. What is left in the diff
  is the scrolling playfield grid, and the micro LEDs and shards, which are placed or turned at random on every load.
- The edge light now reaches every material instead of the few built early. With its state at intensity 1 it adds 0.5 of 255 on
  average and at most 50, near the top target; the old four added 0.04 and at most 61 (MEDIUM).
- The ball light, which never showed, now tints what is within 5 units of the main ball.

**Draw calls.** `applyTableDecorations` built 392 small static meshes and drew each one. They are now merged by material into 37
(`decoration/merge-static.ts`), as are the 25 chrome balls in the tray. The same spec fails over 400 draws per frame on MEDIUM.

## Bundle budget

`node scripts/check-bundle-size.mjs --print` reports `entryGzipKb` (the module script `index.html` boots) and
`initialJsGzipKb` (entry + every modulepreloaded chunk except `babylon-core`). The second number cannot be improved
by moving code into an eagerly loaded manual chunk. There are no app-code manual chunks any more (#503 A1: the
former `ui-overlays` chunk was modulepreloaded but not precached, so the PWA could not boot offline), and
`check:bundle` now fails when any modulepreloaded chunk is missing from the service-worker precache.

| date | commit | entryGzipKb | initialJsGzipKb | precacheTotalKiB |
|---|---|---:|---:|---:|
| 2026-10-09 | working tree on `claude/441-residual-lifecycle-gaps` (dist built 2026-10-08) | 205.77 | 233.27 | 6239.74 |
| 2026-10-29 | #484 (`ShadowRig`, `createCanvasTexture`, mirror removed) | 206.69 | 235.47 | 5534.29 |
| 2026-11-13 | `515bf7b` (base of #524) | 240.92 | 240.92 | 5985.15 |
| 2026-11-13 | #524 (`material-basic` / `-transient` / `-trail`, `TransientField`, floating pool) | 243.19 | 243.19 | 5990.91 |

#443 slices A + B, `entryGzipKb` per commit (the issue asks for no more than +1 KB over the base):

| commit | change | entryGzipKb | Δ vs base |
|---|---|---:|---:|
| `e8023f9` | base | 205.01 | — |
| `757d440` | B1+B5 | 205.12 | +0.11 |
| `124f0ee` | B4 | 205.21 | +0.20 |
| `8ce3b02` | B3 | 205.35 | +0.34 |
| `876aeb0` | A3 gate | 206.76 | +1.75 |
| `742680f` | A1 | 207.38 | +2.37 |
| `acb6dea` | A2 | 208.67 | +3.66 |
| `8206c23` | A4a | 209.33 | +4.32 |
| `6391cfb` | A4b | 209.30 | +4.29 |
| `7f7e7b3` | static-scene stack as its own chunk (`static-scene-install`, loaded during init) | 206.39 | **+1.38** |

The gate, the frozen-material set, the frozen active-mesh list and the skybox clear skip are now one dynamic chunk, so the entry
keeps only the call sites; what is left over the +1 KB is boot-time code (shadow / mirror tier resolution, the decor merge and the
allowlist registration, the pin-lattice builder, the HIGH prepass glue). `initialJsGzipKb` is 233.88 at `7f7e7b3`.
