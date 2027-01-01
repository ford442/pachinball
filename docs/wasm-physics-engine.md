# WASM Physics Engine

> C++ simulation core for Pachinball, compiled to WebAssembly via Emscripten.
> It is the **production physics engine** (`wasm-owner`, see
> [`src/config/physics.ts`](../src/config/physics.ts)). Since #412 the owner boot never
> loads Rapier: builders author through a narrow physics API, bodies are keyed on WASM
> public ids, and `@dimforge/rapier3d-compat` is fetched lazily only for the explicit
> `rapier` / `wasm-mirror` modes or when the WASM bundle is missing (fail-closed fallback).

---

## Motivation

Pachinball started on Rapier 3D WASM + Babylon.js. The custom C++ core replaced
Rapier as the simulation owner because it unlocks:

| Benefit | Detail |
|---------|--------|
| **Performance** | Dense simulations (gold-ball swarms, adventure pin fields) run 2–4× faster with a solver tuned for sphere-only workloads. |
| **Determinism** | Fixed-point or bit-exact arithmetic paths are trivial to add in C++. |
| **Portability** | The same C++ source can be used on native desktop builds for benchmarking. |
| **Custom physics** | Trap mechanics, launcher arcs, and pin-field generation can live directly in C++. |
| **Ecosystem fit** | Aligns with the ford442 org-wide Emscripten work (ProjectM, Tetris_WebGPU, rubberband-wasm). |

---

## Architecture overview

```
TypeScript (game logic: table builders, balls, toys, adventure tracks)
        │  PhysicsApi / PhysicsWorldSink / PhysicsBody (src/core/physics-api.ts)
        ▼
WASM_PHYSICS_API + WasmTableWorld  ◄──── src/wasm/wasm-{physics-api,table-world,body}.ts
        │  TableColliderDesc per body; balls are C++ bodies from birth
        ▼
WasmOwner / WasmMirror  ◄──── src/game/physics/wasm-{owner,mirror}.ts
        │  WasmSimEngine (src/wasm/wasm-sim-engine.ts)
        ├───────────────────────────────┐
        ▼ in-process                    ▼ wasm-worker
WasmPhysicsEngine                PhysicsWorkerClient ──postMessage──► physics-worker.ts
 src/wasm/PhysicsModule.ts        (physics-worker-protocol.ts)          └─► WasmPhysicsEngine
 + physics-module-bodies.ts
 + physics-module-adventure.ts
        │  dynamic import
        ▼
PhysicsModule.js / .wasm  ◄─── public/wasm/ (Emscripten output, npm run build:wasm)
        │  Embind (native/src/bindings.cpp)
        ▼
C++ PhysicsWorld  ◄──── native/src/PhysicsWorld.{h,cpp}
        │
   ┌────┴──────────────┬──────────────┬───────────────┐
   BodyStore         Narrowphase   HingeJoint   ContactListener
```

The C++ engine is a sphere-and-capsule rigid-body solver with dynamic boxes,
static boxes / capsules / cylinders / spheres / triangle meshes, kinematic movers,
sensor volumes, force fields and world-anchored hinges. It owns the table and every
adventure track in production. Collision response includes a **normal
impulse**, **Coulomb friction** (geometric-mean combine `μ = sqrt(μ_a μ_b)`),
**spherical inertia** `I = 2/5 m r²` with integrated orientation, and a small
**rolling-resistance** term so balls settle instead of rolling forever.

---

## Directory structure

```
native/
├── CMakeLists.txt               Emscripten + native (Catch2, libFuzzer) build config
├── .clang-tidy                  clang-tidy checks (`npm run lint:native`; warnings are errors in CI)
├── .clang-format                Changed-lines formatter config (`npm run format:native`; not a gate)
├── src/
│   ├── MathTypes.h              Vec3, Quat, Transform
│   ├── Boundary.h               Input checks at the API edge: int → enum, rotations, directions (#520 row 10)
│   ├── BodyDesc.h               BodyType / Shape enums + RigidBodyDesc (createRigidBody descriptor)
│   ├── DynamicBox.cpp           Dynamic oriented-box bodies (createBoxBody)
│   ├── BodyStore.h / .cpp       SoA body storage (the only body model) + BodyView
│   ├── HandleTable.h            Stable body / hinge handles
│   ├── BroadphaseGrid.h / .cpp  Uniform 3D grid broadphase, cubic cells (sleepers stay in as targets for awake bodies and movers)
│   ├── Narrowphase.cpp          Pair tests (sphere / capsule / box / statics) + the contact impulse
│   ├── ContactQueries.h / .cpp  Sphere-vs-static queries (normal + depth), one per static family; ProbeHit (#520 row 4)
│   ├── ShapeContacts.cpp        Capsule / box bodies vs statics through probes (#520 row 4)
│   ├── CollisionFilter.h        membership/filter masks (mirrors CollisionGroups)
│   ├── StaticShapes.h / .cpp    Static plane / box / capsule / cylinder / sphere / cone descs, handle cap
│   ├── WorldParams.h            WorldParams, NaNQuarantine, substep / accumulator bounds
│   ├── Cylinder.h / .cpp        Static cylinder (closed-form sphere vs cylinder)
│   ├── Cone.cpp                 Static cone — ball-trap funnels (closed-form sphere vs cone)
│   ├── PinField.h / .cpp        Pin field — a whole pachinko lattice as ONE static handle (#421)
│   ├── TriangleMesh.h / .cpp    Static triangle mesh (addStaticTriangleMesh)
│   ├── VolumeShape.h / .cpp     Box / Cylinder / Sphere tag for movers + sensors
│   ├── KinematicMover.h / .cpp  Pose-driven kinematic movers
│   ├── KinematicBody.cpp        Runtime setBodyType + kinematic rigid-body targets (toy capture)
│   ├── SensorVolume.h / .cpp    Enter/Stay/Exit trigger volumes
│   ├── ForceField.h / .cpp      Oriented force / acceleration regions
│   ├── HingeJoint.h / .cpp      World-anchored revolute hinge + motor
│   ├── ContactListener.h        Contact-event queue + packed contact buffer
│   ├── PhysicsWorld.h / .cpp    Simulation world: bodies, colliders, handle ranges
│   ├── PhysicsWorldStep.cpp     step() / substep(): integration, broadphase, solver loop, transform scatter
│   ├── Snapshot.h / .cpp        serialize() / getStateHash(): versioned LE world snapshot + static hash (#422)
│   ├── SnapshotRestore.cpp      restore(): two-phase decode → validate → commit
│   ├── SnapshotInternal.h       Column lists + codec helpers shared by the save / restore TUs
│   ├── SnapshotCodec.cpp        Little-endian word writer / reader + FNV-1a hasher for snapshots
│   ├── SolverConstants.h        Constants shared across resolver TUs (one definition — unity-build safe)
│   └── bindings.cpp             EMSCRIPTEN_BINDINGS (Embind) — Emscripten only
├── tests/                       Catch2 (native build only)
│   ├── physics_world_test.cpp   Integration, contacts, broadphase, sleep, benchmark
│   ├── hinge_friction_test.cpp  Friction / spin / rolling resistance + hinges
│   ├── static_shapes_test.cpp
│   ├── adventure_geometry_test.cpp
│   ├── kinematic_mover_test.cpp
│   ├── sensor_volume_test.cpp
│   ├── collision_filter_test.cpp
│   ├── kinematic_body_test.cpp  Runtime body type: capture, steer, release (#420)
│   ├── cone_test.cpp            Static cone: apex / slant / base / inside / groups (#420)
│   ├── pin_field_test.cpp       Pin field: 12×12 fall-through, keep-out, mask, dropout, parity, handle cap (#421)
│   ├── snapshot_test.cpp        World snapshot: rewind / fresh-table restore bit-exact, manifold, mismatch, malformed (#422)
│   ├── sleeper_contact_test.cpp Sleeping balls stay collidable: kinematic / rolling ball wakes one on contact, proximity does not
│   ├── axis_pull_field_test.cpp Axis-pull well: horizontal pull, linear falloff, extents, flags, groups, wake, snapshot hash
│   ├── point_pull_field_test.cpp Magnet: catch and release, clamp, falloff, braking, flags, groups, snapshot mid-hold
│   ├── state_hash_test.cpp      getStateHash(): plunge scene determinism, one-ulp sensitivity, restore round trip, parity fixture (#459)
│   ├── golden_trace_test.cpp    Golden traces: committed FNV-1a hashes of three scenes — any numeric drift fails here (#442)
│   ├── broadphase_test.cpp      Cell coordinates clamp before the int cast: playfield cells unchanged, NaN / ±inf / 1e25 finite (#487)
│   ├── correctness_bugs_test.cpp #504 §1: box face normals (z depth, −Y), snapshot WorldParams validation, setRotation wakes
│   ├── correctness_520_test.cpp #520 §1 rows 8–10, 12: restore validation, rawDt clamp, boundary sanitising, hinge lifetime
│   ├── correctness_520_solver_test.cpp #520 §1 rows 1, 3, 6, 7, 11 + WorldParams: hinge impulse, sleep, kinematic sweeps, pin keys, plane restitution
│   ├── shape_contacts_test.cpp  #520 row 4: capsules and boxes against every static family
│   └── test_helpers.hpp         Shared test utilities
└── fuzz/                        libFuzzer targets (clang, ASan + UBSan; `npm run fuzz`)
    ├── fuzz_common.hpp          Input reader, invariant hook, table builder matching a blob's static counts
    ├── fuzz_snapshot_restore.cpp restore() on untrusted bytes → 8 steps → hash; corpus: golden tapes' frame-0 snapshots
    └── fuzz_command_stream.cpp  PhysicsWorkerCommand-shaped streams; own snapshot always restores, replay is deterministic

src/wasm/
├── wasm-types.ts                TypeScript interfaces matching the Embind API
├── wasm-types-conformance.ts    Type-only: wasm-types.ts vs generated/PhysicsModule.d.ts (tsc -b fails on drift)
├── generated/PhysicsModule.d.ts Emscripten --emit-tsd output for bindings.cpp (committed; CI diffs it)
├── PhysicsModule.ts             WasmPhysicsEngine: load, world, step, transform / contact buffers, snapshots
├── physics-module-bodies.ts     Plane / box / capsule statics, rigid bodies, hinges, transform-query fallbacks
├── physics-module-adventure.ts  Cylinder / sphere / cone / pin field / mesh / mover / sensor / box body / force field
├── wasm-sim-engine.ts           WasmSimEngine interface (in-process engine + worker client)
├── physics-worker-protocol.ts   Worker command union + id shadow (+ snapshot request/reply)
├── physics-worker-runtime.ts    applyPhysicsCommand / WorkerSnapshotPublisher
├── physics-shared-layout.ts     Versioned SharedArrayBuffer snapshot layout (seqlock + contact ring)
├── physics-worker-client.ts     Main-thread PhysicsWorkerClient
├── physics-worker-boot.ts       Worker creation + init handshake (error / timeout → fallback), prewarm slot
├── bundle-url.ts                resolvePhysicsBundleUrl: public-root bundle URL against the page, not the importing chunk (#519)
├── physics-command-log.ts       PhysicsCommandLog: structure + checkpoints + commands since, to rebuild a dead worker in-process (#503)
├── physics-worker.ts            Dedicated Worker entry
├── contact-buffer.ts            Packed contact codec
├── transform-buffer.ts          Packed transform codec
├── snapshot-layout.ts           readSnapshotIds: id table / hinges / step count of a world snapshot
├── wasm-physics-api.ts          WASM_PHYSICS_API: descriptor-recording RigidBodyDesc / ColliderDesc / JointData
├── wasm-table-world.ts          WasmTableWorld: the owner-path PhysicsWorldSink (bodies, colliders, joints)
├── wasm-body.ts                 WasmBody / WasmCollider: WASM-id-keyed bodies (linked to C++ or pose stores)
└── index.ts                     Barrel export

src/game/physics/
├── wasm-bridges.ts              Picks and rebuilds the mirror / owner bridge for the physics mode
├── wasm-owner.ts                wasm-owner / wasm-worker driver + WASM-id contact resolution
├── wasm-mirror.ts               wasm-mirror driver (Rapier-authoritative parity path)
├── wasm-static-export.ts        TableColliderDesc → C++ statics / sensors / kinematic movers
└── wasm-adventure-export.ts     AdventureColliderDesc → C++

scripts/
├── build-wasm.sh                Emscripten build helper (Release/Debug/Assert/bench)
├── build-wasm-colab.sh          Thin Colab wrapper → build-wasm.sh
├── bench-wasm-flags.mjs         50-sphere flag A/B/C microbench
├── print-wasm-flags.mjs         Print the effective CMake WASM flags
├── run-wasm-parity.mjs          Native + WASM parity (WASM_MODULE_PATH override)
├── check-compile-db.mjs         clangd compile_commands.json smoke check
└── check-wasm-docs.mjs          Fails when this doc drifts from CMake / sources

public/wasm/                     Generated at build time (git-ignored)
├── PhysicsModule.js
└── PhysicsModule.wasm
```

---

## Building

### Prerequisites

The Emscripten SDK is **pinned** in [`.emsdk-version`](../.emsdk-version)
(currently 7.0.5), installed from the emsdk repository commit in
[`.emsdk-commit`](../.emsdk-commit). CI installs exactly that (the
`.github/actions/setup-emsdk` composite action); `build-wasm.sh` **fails on any
other `emcc`, locally too** (#519): a binary from another compiler has another
`wasmSha256`, so the tapes recorded on it never verify on the shipped build, and
parity and the bench numbers are only checked on the pin.
`PACHINBALL_ALLOW_EMSDK_MISMATCH=1` downgrades the failure to a warning for
toolchain experiments; never ship or record tapes from such a build. Bumping
either pin is a reviewed change that re-runs `test:wasm-parity`,
`verify:replay` (the goldens must not move: a toolchain bump is not a numeric
change) and `bench:wasm-flags`. It also changes `wasmSha256`, so archive the
build that is live (`npm run release:archive`) before deploying the new one.

```bash
# Install and activate the pinned Emscripten SDK (one-time, and after a pin bump)
git clone https://github.com/emscripten-core/emsdk.git
cd emsdk
./emsdk install "$(cat ../pachinball/.emsdk-version)"
./emsdk activate "$(cat ../pachinball/.emsdk-version)"
source ./emsdk_env.sh   # add to ~/.bashrc or ~/.zshrc
```

CMake ≥ 3.25 must also be in `PATH`.

### Release build (production path)

```bash
npm run build:wasm
# Equivalent: bash scripts/build-wasm.sh
```

Copies `PhysicsModule.js` + `PhysicsModule.wasm` to `public/wasm/`. Does **not**
copy source maps. **SIMD and LTO default ON** (see [`docs/WASM_BENCH_RESULTS.md`](WASM_BENCH_RESULTS.md)).

### Debug build

```bash
npm run build:wasm:debug
# Equivalent: bash scripts/build-wasm.sh --debug
```

`-O0 -g -gsource-map` with `ASSERTIONS=2`. Copies `PhysicsModule*.map` into
`public/wasm/` for browser DevTools. Do not ship debug artefacts in production
`dist/`.

### RelWithAsserts (CI parity)

```bash
npm run build:wasm:assert
# Equivalent: bash scripts/build-wasm.sh --assert
```

`-O3` + `ASSERTIONS=1` + `ENVIRONMENT=web,worker,node` → `native/build-assert/`
(does **not** overwrite `public/wasm/` unless `WASM_INSTALL_ASSERT=1`). This is
the bundle everything Node-side loads: `test:wasm-parity` (which builds it when
missing) and the `RUN_WASM_PARITY` vitest suites via `tests/helpers/wasm-bundle.ts`.
The shipped `public/wasm/` bundle is `web,worker` only and cannot be
instantiated from Node. `WASM_MODULE_PATH` (repo-relative) overrides the path.

```bash
npm run test:wasm-parity
RUN_WASM_PARITY=1 npx vitest run tests/replay-snapshot-wasm.test.ts
```

### SIMD / LTO (default ON)

```bash
bash scripts/build-wasm.sh --no-simd --no-lto   # opt out
# or: PACHINBALL_WASM_SIMD=OFF PACHINBALL_WASM_LTO=OFF npm run build:wasm
```

Print the CMake source-of-truth line (also logged on the `wasm_parity` CI job):

```bash
npm run print:wasm-flags
# [wasm-flags] SIMD=ON LTO=ON ENV=web,worker INITIAL_MEMORY=16777216 MAXIMUM_MEMORY=268435456 STACK_SIZE=262144
```

### Flag matrix microbench build

```bash
bash scripts/build-wasm.sh --bench-matrix
node scripts/bench-wasm-flags.mjs
# or: npm run bench:wasm-flags
```

Writes `native/build-bench/{baseline,simd,simd-lto}/` and never touches
`public/wasm/`.

---

## Emscripten flag matrix

Configured in [`native/CMakeLists.txt`](../native/CMakeLists.txt). Every
`target_link_options` / `target_compile_options` entry has an inline rationale.

### Always-on (all configs)

| Flag | Rationale |
|------|-----------|
| `-sEXPORT_ES6=1` | ES module import from Vite / dynamic `import()` |
| `-sMODULARIZE=1` | Factory `await PhysicsModule()` |
| `-sEXPORT_NAME=PhysicsModule` | Name expected by `src/wasm/PhysicsModule.ts` |
| `-sSTRICT=1` | No deprecated settings and no implicit system libraries — everything the module links is spelled out (`-lembind`, `--no-entry`) |
| `--no-entry` | Library module: no `main()` (required under `STRICT`) |
| `-lembind` | Embind surface in `bindings.cpp` (the explicit library form of the old `--bind` alias) |
| `-sENVIRONMENT=web,worker` | Cache variable `PACHINBALL_WASM_ENVIRONMENT`. The shipped bundle runs on the main thread and in the wasm-worker Dedicated Worker (#361) and carries **no Node shims**. `build-wasm.sh --assert` / `--bench-matrix` pass `web,worker,node` because parity, the `RUN_WASM_PARITY` vitest suites and the bench load those artefacts from Node (`tests/helpers/wasm-bundle.ts`). |
| `-sINCOMING_MODULE_JS_API=[]` | Every caller invokes the factory with no options (the `.wasm` is located via `import.meta.url`), so the glue reads no `Module.*` overrides |
| `-sFILESYSTEM=0` | No FS APIs in the physics module — smaller JS glue |
| `-sALLOW_MEMORY_GROWTH=1` | Heap grows for large ball swarms |
| `-sINITIAL_MEMORY=16777216` | 16 MB initial heap (`emmalloc`; grows if needed) |
| `-sMAXIMUM_MEMORY=268435456` | Growth stops at 256 MiB: a runaway allocation fails loudly instead of eating the tab (a full table is a few MiB) |
| `-sSTACK_SIZE=262144` | 256 KiB stack — the solver never recurses; 4× the 64 KiB default as headroom |
| `-sEXPORTED_RUNTIME_METHODS=["HEAPF32","HEAPU32"]` | `HEAPF32` for packed contact/transform buffer views and mesh vertices; `HEAPU32` for mesh indices — no `addFunction` / UTF8 helpers |
| `-sEXPORTED_FUNCTIONS=["_malloc","_free"]` | `addStaticTriangleMesh` takes heap pointers, so JS allocates + frees the triangle soup around the call |
| `-sMALLOC=emmalloc` | Smaller allocator after setup |
| `--closure=1` | Minify JS glue (parity-validated) |
| `-fno-exceptions` | No `try`/`throw` in `native/src` — drops EH runtime |

**64-bit values.** The pinned SDK always has BigInt integration on (`-sWASM_BIGINT`
is deprecated there, so it is not passed). The `uint64_t` returns —
`getStepCount`, `getStaticContentHash`, `getStateHash`, `getContactGeneration` — therefore
cross losslessly as JS `BigInt`. `WasmPhysicsEngine` (`PhysicsModule.ts`) is the
only place that converts them: to a number, and the hash to 16 hex chars, so
nothing past it changes type (`getStateHash()` keeps returning the same 16 hex
chars it did as a string binding). `run-wasm-parity.mjs` checks the hash is a
`BigInt` equal to the snapshot header's words.

### Compile policy (native **and** WASM)

Two INTERFACE targets are linked into every target that compiles project
sources — `pachinball_physics_native`, `physics_world_test` and
`PhysicsModule` — so `bindings.cpp` meets the same bar as the solver.

| Target | Flags | Rationale |
|--------|-------|-----------|
| `pachinball_warnings` | `-Wall -Wextra -Werror -Wshadow -Wconversion -Wsign-conversion -Wdouble-promotion -Wold-style-cast` | One warning policy for g++, clang and em++; `bindings.cpp` was previously never warning-checked. `-Wdouble-promotion` and `-Wconversion` catch a stray `0.5` turning an f32 expression into f64 (a numeric change); `-Wsign-conversion` / `-Wold-style-cast` keep index and id arithmetic explicit. Catch2 itself is fetched `SYSTEM` and never compiled with them |
| `pachinball_fp` | `-ffp-contract=off` | Native ↔ WASM byte-exact parity: GCC defaults to `fast` outside ISO mode and would fuse `a*b+c` into FMA on aarch64 or `-march=native`. No numeric change today — the golden traces and parity fixture are identical with and without it |

The language mode is ISO `-std=c++17` (`CMAKE_CXX_EXTENSIONS OFF`), not
`gnu++17`, so GCC's GNU-mode `-ffp-contract=fast` default cannot come back
if `pachinball_fp` is ever dropped from a target.

### Per-config compile / link

Emscripten targets only. The native Catch2 tree (`native/build-native`, `npm run test:native`)
adds **no** `-O` of its own — `CMAKE_CXX_FLAGS_<CONFIG>` owns the level there, so every entry in
its `compile_commands.json` carries exactly one. It is configured with an explicit
`-DCMAKE_BUILD_TYPE=Debug` by `npm run compile-db`; see the root `.clangd`.

| Config | Compile | Link assertions | Source maps |
|--------|---------|-----------------|-------------|
| **Release** (default / production) | `-O3` | `ASSERTIONS=0` | none |
| **Debug** | `-O0 -g -gsource-map` | `ASSERTIONS=2` | yes (`.map` → `public/wasm/` only for `--debug`) |
| **RelWithAsserts** | `-O3` | `ASSERTIONS=1` | none; artefact in `native/build-assert/` |

### CMake options

| Option | Default | Flags | Notes |
|--------|---------|-------|-------|
| `PACHINBALL_WASM_SIMD` | ON | `-msimd128` (compile + link) | Auto-vectorize only; no hand `wasm_simd128` intrinsics |
| `PACHINBALL_WASM_LTO` | ON | `-flto` (compile + link) | Production default after 2026-08-14 bench |
| `PACHINBALL_WASM_EMIT_TSD` | OFF (`build-wasm.sh` turns it on for Release) | `--emit-tsd <build>/PhysicsModule.d.ts` | Embind TypeScript declarations; needs `tsc` on `PATH` (the repo's after `npm ci`, behind the `scripts/emcc-tsc/tsc` shim that adds `--ignoreConfig` so TypeScript 6 does not fail with TS5112). Copied to `src/wasm/generated/PhysicsModule.d.ts`, which is committed — CI rebuilds and fails on a diff. Does not change `.js` / `.wasm` |

### Generated declarations (`src/wasm/generated/`)

`src/wasm/generated/PhysicsModule.d.ts` is Emscripten's own view of
`bindings.cpp` (exact arities, `bigint` for the `uint64_t` returns, every enum
member). Never edit it by hand: `npm run build:wasm` rewrites it, and CI fails
if a `bindings.cpp` change lands without the regenerated file. Two checks keep
the hand-written `wasm-types.ts` (which adds docs, optional members for older
bundles, and engine-facing types) honest against it:

- `src/wasm/wasm-types-conformance.ts` — type-only; `tsc -b` fails when a
  binding is missing from `WasmPhysicsWorldInstance`, a declared member is no
  longer bound, or arity / return type differ.
- `tests/wasm-generated-types.test.ts` — pins `BodyType`, `Shape`,
  `VolumeShape` and `ForceSpace` (and their `physics-module-adventure.ts`
  mirrors) to the generated values.

### Embind migration (non-goal)

Stay on Embind until profiles show glue overhead dominating step time. A raw C
API / wasm-bindgen-style surface is deferred.

Re-checked with the 7.0.5 pin (#666). Since 7.0.1 Embind writes its JS invokers
at link time instead of building them with `new Function` at runtime, so the
glue no longer needs `unsafe-eval` under a CSP; it is 11 KB larger for it
(2.3 KB gzip). Emscripten promises no ABI between versions, but the module is
one link of our own sources plus the SDK's libraries, never a prebuilt archive,
so the registration code and the glue always come from the same `emcc`.
`test:wasm-parity` passes the `value_object`s JS can hand over (`WorldParams`,
`RigidBodyDesc` and their nested `Vec3`s) through the compiled bundle;
`HingeDesc` is registered but no bound function takes it.

### Flag microbench (50 spheres)

Scenario: floor plane + 50 dynamic spheres, warmup 30 steps, timed 300 steps
at `1/60` s. Host: Linux build environment (2026-08-07).

| Combo | Flags | mean ms | p50 ms | p95 ms | .wasm KiB |
|-------|-------|---------|--------|--------|-----------|
| A Baseline | Release + always-on size/env | 0.0445 | 0.0367 | 0.0692 | 28.6 |
| B +SIMD | A + `-msimd128` | 0.0611 | 0.0431 | 0.0875 | 29.3 |
| C +SIMD+LTO | B + `-flto` | 0.0452 | 0.0356 | 0.0775 | 28.6 |

**Canonical numbers:** [`docs/WASM_BENCH_RESULTS.md`](WASM_BENCH_RESULTS.md) (2026-08-14) — SIMD+LTO **ON**, 16 MiB heap, `-O3`, `emmalloc`, `--closure=1`. Production combo is **C**.

Historical 2026-08-07 table above is retained for comparison only; do not copy those defaults. Its `.wasm KiB` column is from the 50-sphere build of that day: the current Release artefact (pin fields, meshes, force fields, snapshots, state hash) is ~190 KiB (193,907 bytes with emcc 6.0.13 on 2026-10-23).

**Other decisions:**
1. **No `-pthread` / `SharedArrayBuffer` yet** — #361; ENVIRONMENT already includes `worker` so the glue can instantiate off-thread without a rebuild of that flag.
2. **Regenerate metrics:** `npm run bench:wasm-flags`.

---

## TypeScript integration

```typescript
import { WasmPhysicsEngine } from './src/wasm'

const engine = new WasmPhysicsEngine()

// Load WASM (async — do once at startup; main.ts starts the fetch in parallel
// with Babylon engine creation via preloadWasmPhysicsNow())
await engine.load()              // uses './wasm/PhysicsModule.js' by default

// Wire EventBus for contact events
engine.init(eventBus)

// Add a static floor plane (y=0, normal pointing up)
engine.addStaticPlane({ x: 0, y: 1, z: 0 }, 0)

// Create a dynamic sphere body
const id = engine.createBody({
  position:     { x: 0, y: 5, z: 0 },
  radius:       0.12,
  mass:         0.08,
  restitution:  0.6,
})

// Per-frame in the render loop
const alpha = engine.step(deltaTime)   // returns interpolation alpha

// Query position for mesh sync
const pos = engine.getPosition(id)
mesh.position.set(pos.x, pos.y, pos.z)

// Cleanup
engine.dispose()
```

### EventBus events

| Event | Payload | When |
|-------|---------|------|
| `wasm:physics:contacts` | `WasmContactBatch` | Once per drained contact buffer (each physics step; a wrapped worker ring drains as two) |
| `wasm:physics:contact` | `WasmContactEvent` | Each contact pair, each physics step — **only while it has a subscriber** |

Both come from `ContactBatchEmitter` (`src/wasm/contact-buffer.ts`). The batched event is the
zero-allocation path (#488 §5): `batch.data` is the packed buffer (`CONTACT_STRIDE` floats per
contact) as a typed-array view — into WASM memory or a reused buffer — and the batch object is
reused, so both are valid only during the emit. Read it in place with `contactPhaseAt` /
`decodeContactAt` (one reused `createContactRecord()`), and honour `batch.count`, not
`data.length`. The per-contact event builds a fresh record per contact; it stays for consumers
that have not moved to the batch, and the engines skip it entirely once nothing listens.

```typescript
const scratch = createContactRecord()
eventBus.on('wasm:physics:contacts', ({ data, count, stride }) => {
  for (let i = 0; i < count; i++) {
    if (contactPhaseAt(data, i, stride) !== ContactPhase.Enter) continue
    const c = decodeContactAt(data, i, scratch, stride) // overwritten next iteration
    console.log(`Contact: body ${c.bodyId1} hit body ${c.bodyId2}`)
  }
})

// Legacy, allocates per contact:
eventBus.on('wasm:physics:contact', (evt) => {
  // evt.bodyId1, evt.bodyId2, evt.normal, evt.point, evt.impulse, evt.isEntering
})
```

`decodeContactBuffer(data, count, stride, out)` and `decodeTransformSlot(data, id, stride, out)`
take an optional reusable `out` (array / record) for per-frame callers; without it they return
fresh objects as before.

---

## Physics engine modes

Production physics runs on the C++ engine for the table **and** every catalogued
adventure track (see *Adventure geometry* below), **in-process** (`wasm-owner`,
`WASM_PHYSICS.defaultEngine`) on every page, cross-origin isolated or not (#444).
Only in-process runs replay step-exactly, so only they can be verified and
ranked (`docs/API_CONTRACT.md`). The Dedicated Worker (`wasm-worker`) is opt-in:
`?physics=wasm-worker` for one page load, or the localStorage flag below. On an
isolated page (production Apache and the Vite servers send COOP/COEP; see
`docs/cross-origin-isolation.md`) it uses the shared-memory snapshot transport.

Init fail-closes down a ladder and logs `[Bootstrap][physics-degrade]` (also
`window.physicsDegradeReason`) at each rung it takes:

1. **Worker → in-process owner.** The worker client chunk fails to import, or the worker
   does not answer `init` with `ready`: it replied `error`, its script failed to load or
   threw (a Worker `error` / `messageerror` event), or `WASM_PHYSICS.workerReadyTimeoutMs`
   (10 s) passed. `startPhysicsWorker()` (`src/wasm/physics-worker-boot.ts`) settles boot
   on each of these and terminates the worker, so boot never hangs on it.
2. **Owner → Rapier.** `public/wasm/PhysicsModule.wasm` is missing or fails to compile;
   Rapier is imported lazily.

`window.currentPhysicsEngine` reports the engine that actually served the last
init/step (`rapier` | `wasm-mirror` | `wasm-owner` | `wasm-worker`), not the
localStorage preference.

Set via `?physics=<value>` (this page load) or `localStorage['pachinball:physics-engine']`:

| Mode | Value | Behaviour |
|------|-------|-----------|
| **WASM owner** (default) | `wasm-owner`, or unset | WASM owns balls + the table scope + **native hinge flippers** + adventure track geometry and gizmos. Rapier is never loaded: no module, no `World` (`getRapier() === null`, `lastRapierStepMs === 0`). |
| **Rapier** | `rapier` (explicit) | Dev / degrade path: full Rapier simulation, and the fail-closed fallback when the WASM bundle is missing — Rapier is imported lazily (`loadRapier()`). Kept deliberately and covered by `tests/physics-degrade.spec.ts` and the fallback case in `tests/wasm-owner-adventure-cutover.spec.ts`. |
| **WASM mirror** | `wasm-mirror` or legacy `wasm` | Rapier authoritative (loaded at boot); WASM steps ball+bumper subset and poses sync Rapier↔WASM each frame |
| **WASM worker** (opt-in) | `wasm-worker` | Same ownership as `wasm-owner` — table **and** adventure tracks — but `PhysicsWorld` runs in a Dedicated Worker (**one physics frame of extra latency**). Snapshots arrive over a SharedArrayBuffer when the page is cross-origin isolated, otherwise as transferred `ArrayBuffer`s; see *Worker transport*. Its runs are not verifiable: game code reads the worker's step results a frame late, and how late varies by machine. Worker construction / load failure / timeout falls back to in-process `wasm-owner` with the degrade marker. `tests/wasm-worker-default.spec.ts` covers the owner default on isolated and non-isolated pages, the opted-in worker, and a worker script that cannot load. `tests/wasm-worker-api-parity.test.ts` fails the build if an engine method has no worker command; `tests/physics-worker-shared-parity.test.ts` runs the worker path against real C++ and requires identical handles, poses and contacts. |

Mirror mode remains a WASM parity path on Rapier bodies. Owner mode has no Rapier bodies at
all (see *Table authoring and WASM-id identity* below): each flipper is a dynamic WASM capsule
with a world-anchored hinge (`PhysicsWorld::createHinge` / `setHingeMotor`), linked to the
`WasmBody` the flipper builder authored so meshes interpolate from the C++ pose directly.

```javascript
// Dev console — mirror
localStorage.setItem('pachinball:physics-engine', 'wasm-mirror')

// Owner mode — in-process C++ world (the default)
localStorage.setItem('pachinball:physics-engine', 'wasm-owner')

// Worker mode — same as owner, C++ world off the main thread (opt-in; runs are not verifiable)
localStorage.setItem('pachinball:physics-engine', 'wasm-worker')

// Back to the default (in-process owner)
localStorage.removeItem('pachinball:physics-engine')

// Explicit Rapier override
localStorage.setItem('pachinball:physics-engine', 'rapier')
location.reload()
```

Debug HUD (Developer settings → Enable Debug HUD) shows `engine` (`wasmMode`), `wasm ms`, `rapier ms` (owner), and `mirror ms` (mirror sync overhead) under the Physics panel, and `wasm unexported` (table colliders the C++ owner is not simulating) under Campaign. Physics debug draw in owner/worker mode reads packed C++ transform/contact buffers plus the exported collider descriptors.

---

## Static colliders (Phase 2a)

The C++ engine supports oriented static boxes, capsules, cylinders, spheres
and cones in addition to infinite planes and sphere bodies:

```typescript
engine.addStaticBox(
  { x: 0, y: 0, z: 0 },           // centre
  { x: 2, y: 0.5, z: 2 },         // half-extents
  { x: 0, y: 0, z: 0, w: 1 },     // rotation quaternion
  0.5,                             // restitution
  0.2                              // friction (Coulomb; combined as sqrt(μ_a μ_b))
)

engine.addStaticCapsule(
  { x: 0, y: 1, z: 0 },           // centre
  0.35, 0.5,                       // radius, half-height (local Y)
  { x: 0, y: 0, z: 0, w: 1 },
  0.5
)

// Slice B — the two shapes the adventure tracks needed. NOTE the argument
// order: this API takes radius BEFORE halfHeight, the opposite of Rapier's
// ColliderDesc.cylinder(halfHeight, radius). Both put the axis on local Y.
// The descriptor factory cylinderDesc() deliberately keeps Rapier's order,
// since it replaces Rapier call sites — wasm-adventure-export.ts is what
// swaps them over.
engine.addStaticCylinder(
  { x: 0, y: 0, z: 0 },           // centre
  0.5, 2.0,                        // radius, half-height (local Y)
  { x: 0, y: 0, z: 0, w: 1 },
  0.4,
  0.2
)

engine.addStaticSphere(
  { x: 0, y: 0, z: 0 },           // centre
  0.5,                             // radius
  0.4,
  0.2
)

// #420 — ball-trap funnels. Apex at +halfHeight on local Y, base disc at
// -halfHeight: Rapier's ColliderDesc.cone(halfHeight, radius), with the same
// radius-first argument swap as the cylinder above.
engine.addStaticCone(
  { x: -5, y: 0.5, z: 10 },       // centre
  0.2, 0.6,                        // base radius, half-height (local Y)
  { x: 0, y: 0, z: 0, w: 1 },
  0.6,
  0.3
)

// Statics are append-only — a rebuilt scene (a new adventure track, a fresh
// WasmOwner.rebuild) must clear first or it stacks a second copy. This
// invalidates every negative handle; dynamic bodies and hinges survive.
engine.clearStaticGeometry()
```

Negative handle ranges, one per shape family (see `native/src/StaticShapes.h`):

| Base | Shape |
|------|-------|
| `-1` | the infinite plane |
| `-1000` | static box |
| `-2000` | static capsule |
| `-3000` | kinematic OBB mover |
| `-4000` | OBB sensor volume |
| `-5000` | static cylinder |
| `-6000` | static triangle mesh |
| `-7000` | force field |
| `-8000` | static sphere |
| `-9000` | static cone |
| `-10000` | pin field (one slot per whole lattice) |

**Force fields** (`native/src/ForceField.cpp`) push every Dynamic body inside a
region once per substep, before integration, so the contribution lands in the same
accumulator as gravity. A kinematic (captured) ball is steered, never pushed. Three
modes share one id space (`-7000`) and one `ForceFieldDesc`:

- **`Directional`** (default): an oriented box with a constant `force` vector —
  updrafts, conveyors, solar wind (`addForceField`, adventure `forceField` segments).
- **`AxisPull`** (`addAxisPullField`): a vertical cylinder — `halfExtents.x` is its
  radius, `halfExtents.y` its half-height — that pulls bodies **horizontally** toward
  its own axis with `strength × (1 − d / radius)`: full at the axis, nothing at the
  rim, never a vertical component. The MagSpin feeder's well. It is a separate Embind
  function so the 15-argument `addForceField` keeps its arity; on the TS side it is
  the same `addForceField` command with `mode: 'axis-pull'` on the (structured-cloned)
  `WasmForceFieldDesc`, so the worker protocol is unchanged and a bundle without it
  stays dormant (`-1`). The mode and strength join the static-content hash only for
  non-`Directional` fields, so directional-only worlds hash and snapshot exactly as
  before (no `SNAPSHOT_VERSION` change).
- **`Point`** (`addPointPullField`, #673): a sphere — `halfExtents.x` is its radius — that pulls bodies
  toward its **centre** with `min(strength × (1 − d / radius), maxPull)` and brakes them by the same
  falloff (`damping × (1 − d / radius) × v`, capped so a step never reverses a body). A playfield
  magnet. Inside 0.25 of the centre the pull scales down to zero, so a held ball comes to rest instead of
  chattering across the middle. The braking is what makes it a magnet: with the pull alone a passing ball
  leaves as fast as it came. Square root only, no trigonometry. On the TS side it is `mode: 'point'` on the
  same command; mode, strength, `maxPull` and `damping` join the static hash for `Point` fields only. Whether a
  magnet is on is its collision groups, which the snapshot already carried, so the layout is unchanged:
  `SNAPSHOT_VERSION` stays, and the frame-0 snapshots inside existing tapes restore as before.

**Sphere vs cylinder** is closed form (`native/src/StaticShapes.cpp`). The ball
centre is transformed into the cylinder's local frame and clamped
independently in the radial and axial directions; that yields the three
regions for free — the curved side (only the radial clamp bites), the flat end
caps (only the axial clamp bites), and the rim circle where both do. A centre
strictly inside the solid falls back to the shallower of the two exit faces.
No GJK, no convex solver — the adventure tracks between them use only cuboid,
cylinder and ball, plus prism-pathway's triangular prisms, which are closed
convex triangle meshes (`triangularPrismLayout`) rather than a hull.

**Sphere vs cone** (`native/src/Cone.cpp`, #420) is closed form too. The solid
is the triangle apex (0, h) / rim (R, −h) / base centre (0, −h) swept around
the axis, and a point's nearest cone point always lies in the half-plane
through the axis and that point — so the query runs in 2D, (ρ, y), against
the base segment and the slant segment, then lifts back along the point's
radial direction. Inside the solid it exits through whichever of the base and
the slant is shallower. The broadphase files a cone under its bounding
cylinder. `run-wasm-parity.mjs` compares a slant hit against Rapier's own cone.
A native cone was chosen over a TS-emitted cylinder + sphere compound: it
added one ~170-line TU and kept `PhysicsWorld.cpp` well under the 500-line cap.

### Pin fields (#421)

A pachinko lattice is ONE static collider, not one cylinder per pin:

```typescript
// src/core/pin-field.ts — PinFieldSpec; object-pachinko.ts builds it via
// pachinkoPinFieldSpec() (src/objects/pachinko-pin-field.ts).
const id = engine.addPinField({
  origin: { x: -12, y: 0.4, z: -5 },   // centre of pin (row 0, col 0)
  rows: 10, cols: 13,
  spacingX: 24 / 13, spacingZ: 2.2,
  rowOffsetX: 12 / 13,                  // odd rows shift half a column
  radius: 0.09, halfHeight: 0.75,       // every pin: this cylinder, local Y axis
  rotation: { x: 0, y: 0, z: 0, w: 1 }, // field orientation
  restitution: 0.65, friction: 0.1,
  keepOuts: KEEP_OUT_BOXES,             // world-XZ rectangles, inclusive edges
  occupancy,                            // optional bit mask, LSB-first, index row * cols + col
  dropoutSeed, dropout,                 // optional seeded removal (lowbias32 hash, 24-bit compare)
})
engine.setCollisionGroups(id, membership, filter)  // one mask for every pin
```

- **Handles.** A field takes one slot of the `-10000` family however many pins
  it holds, so four 400-pin fields plus the table's statics never touch
  `getDroppedStaticCount()` (the cylinder family would have overflowed at
  1000). `getPinFieldPinCount(id)` reports how many pins survived the mask,
  keep-outs and dropout.
- **Collision.** The broadphase half is one world-AABB test per (awake
  sphere, field). The narrowphase moves the ball into the field frame and
  derives the candidate row range and, per row, column range from the ball's
  reach (ball + pin radius): O(1) candidates regardless of field size, never
  `rows × cols` pairs. Each candidate pin runs the exact
  `resolveSphereVsCylinder` that `addStaticCylinder` uses, so a field is
  contact-for-contact interchangeable with the equivalent cylinder loop
  (`pin_field_test.cpp` and `run-wasm-parity.mjs` compare the two).
- **Contacts.** Every pin contact reports the field id as `bodyId2`, with the
  pin's lattice index in contact slot 11 (`PhysicsContact.subIndex`; 0 for all
  other colliders). The manifold is keyed by pair *and* pin index
  (`ContactKey`, #520 row 7), so each pin is its own contact: a ball rolling
  pin → pin gets an Enter per pin and an Exit as it leaves each, and two pins
  touched in one step are two events — per-pin scoring and audio need no
  per-pin handles.
- **Determinism.** `resolvePinField` (TS) mirrors `buildPinField` (C++) rule
  for rule and does its lattice maths in float32 exactly as `PinField::worldPin`
  does, so the visual instances sit on precisely the pins that collide; the
  dropout hash is shared bit-for-bit (goldens in both test suites). A Daily
  Cascade layout records its `pinLattice`; the builder fits the seeded pins
  into an occupancy mask (keep-out safety net applied in TS on the layout's
  double-precision positions, since a seeded pin can land exactly on a keep-out
  edge in float32).
- **Paths.** `WasmTableWorld.createPinField` records one fixed body with one
  `pinField` collider; `wasm-static-export.ts` exports it with a single
  `addPinField`; the worker carries it as one `addPinField` command with the
  occupancy mask transferred. A world without the capability (Rapier —
  `supportsPinFields()` is false) gets one fixed cylinder per pin, from the
  same resolved positions. Debug draw instances one AABB per pin from the
  descriptor (`pinFieldPinBounds`); nothing per pin comes back from C++.

Native C++ tests (no browser, no Emscripten):

```bash
npm run test:native
# Equivalent:
npm run compile-db                      # configure only: Debug + compile_commands.json
cmake --build native/build-native
ctest --test-dir native/build-native --output-on-failure
```

Catch2 is fetched automatically via CMake `FetchContent` on first configure.
Test scenarios (friction and hinge cases live in `hinge_friction_test.cpp`):

| Test | Validates |
|------|-----------|
| `gravity integration` | Semi-implicit Euler velocity/position after one tick |
| `sphere-sphere contact` | Overlapping balls separate; relative velocity resolves |
| `sphere-plane bounce restitution` | Post-bounce speed ratio within bounds for `e=0.6` |
| `energy non-explosion (60 steps)` | Multi-ball swarm stays finite and bounded after 60 ticks |
| `body remove and recreate` | Handle lifecycle and `getActiveBodyCount()` |
| `ball drops on box` | Static OBB collision + settling |
| `ball hits capsule` | Static capsule collision + settling |
| `ball rolls down a static box rotated 15 degrees` | Rotated OBB ramp — no tunnelling, no jitter (adventure ramps are rotated cuboids) |
| `cylinder SIDE / END CAP / RIM` | The three sphere-vs-cylinder regions, each with the expected normal; the rim normal is finite and unit |
| `ball vs static sphere` | Static sphere reflection |
| `filter word excludes a static cylinder / sphere` | Group masks apply to the new shapes |
| `clearStaticGeometry` | Statics drop, handles restart from their bases, dynamic bodies and hinges survive |
| `stationary kinematic capsule supports resting ball` | Kinematic-body capsule shape parity with the static-geometry capsule path |
| `kinematic capsule flings ball` | A moving kinematic capsule imparts its own velocity onto a resting ball |
| `ball rolls down inclined plane` | Coulomb friction converts sliding into rolling |
| `spinning ball deflects on wall contact` | ω × r at the contact produces a tangential impulse |
| `kinematic capsule flick imparts spin` | Flipper-proxy motion with a tangential component spins the ball |
| `ball on flat plane comes to rest` | Rolling resistance + friction settle a sliding ball |
| `orientation integrates from angular velocity` | Quaternion `q` advances from ω and stays unit length |
| `hinge holds angle under gravity` | World-anchored hinge + locked limits keep a hanging body |
| `hinge motor reaches target omega` | Velocity motor hits target ω within ε |
| `hinge angle limits do not explode` | Hard limits stay finite under an aggressive motor |
| `hinge motor wakes sleeping body` | `setHingeMotor` wakes a sleeper |
| `ball resting on a rising kinematic piston is launched upward` (`kinematic_mover_test.cpp`) | Pose-delta velocity actually launches a resting ball, not just teleports geometry |
| `ball on a rotating kinematic platter picks up tangential velocity` (`kinematic_mover_test.cpp`) | ω × r at the mover contact point imparts tangential speed via friction |
| `ball crossing a sensor volume emits exactly one enter and one exit` (`sensor_volume_test.cpp`) | Enter/Stay/Exit lifecycle, zero impulse |
| `ball dwelling inside a sensor for N frames emits N-2 stay events` (`sensor_volume_test.cpp`) | Multi-frame dwell + exit-by-teleport lifecycle |
| `kinematic body crossing a thin sensor in one substep emits begin, then end` / `fast dynamic ball crossing …` / `swept sensor crossing works for a thin cylinder …` (`sensor_volume_test.cpp`) | A volume thinner than a tick of travel still reports Enter then Exit, for a captured ball, a fast ball and a portal-shaped cylinder |
| `a fast ball that passes beside a thin sensor reports nothing` / `a teleport across a sensor between steps is not a crossing` / `a kinematic jump longer than the sweep limit …` / `a swept crossing still honours the sensor's filter mask` (`sensor_volume_test.cpp`) | The sweep adds no false positives: misses, teleports, over-limit jumps and masked-out bodies stay silent |
| `a restored world sweeps the same crossing the original does` (`sensor_volume_test.cpp`) | The sweep origin is transient: a snapshot restore reproduces the crossing |
| `two bodies whose filter masks exclude each other never generate a contact pair` (`collision_filter_test.cpp`) | Broadphase respects membership/filter masks |
| `Dynamic <-> Kinematic round trip preserves mass` (`kinematic_body_test.cpp`) | `setBodyType` zeroes / restores inverse mass; a captured ball ignores impulses |
| `kinematic ball does not respond to gravity` (`kinematic_body_test.cpp`) | No integration or force accumulation while kinematic |
| `release velocity matches the last kinematic delta` (`kinematic_body_test.cpp`) | → Dynamic keeps the pose-delta velocity; free flight continues it |
| `captured ball holds for 30 frames while a second ball rolls past` (`kinematic_body_test.cpp`) | The held ball stays on its targets and deflects the roller without tunnelling |
| `kinematic body skips static solids but still trips sensors` (`kinematic_body_test.cpp`) | No impulse-less contact spam against statics; sensors still see a carried ball |
| `a steered kinematic ball wakes the sleeping ball it drives into` (`sleeper_contact_test.cpp`) | A captured, steered ball no longer passes through a resting one; real contact wakes it |
| `a rolling ball hits a sleeping ball instead of passing through it` (`sleeper_contact_test.cpp`) | The same for a dynamic roller: a sleeper is a target, not a ghost |
| `a sleeper stays asleep while an awake ball passes without touching it` / `two sleepers neither pair nor wake each other` (`sleeper_contact_test.cpp`) | Broadphase proximity alone wakes nothing; sleeper-vs-sleeper adds no pair |
| `axis pull draws a ball horizontally toward the axis` / `… is strongest at the axis and fades linearly to the rim` (`axis_pull_field_test.cpp`) | AxisPull is radial, horizontal-only, `strength × (1 − d / radius)` |
| `axis pull does nothing outside its radius or its height` / `… applies nothing on the axis itself` / `… honours the acceleration flag` (`axis_pull_field_test.cpp`) | Cylinder extents, the dead zone at the axis, m/s² vs newtons |
| `a captured kinematic ball is not pulled` / `axis pull respects group masks and the enabled flag` / `… wakes a sleeping ball inside it` (`axis_pull_field_test.cpp`) | Dynamic-only, group-gated, wakes sleepers |
| `a snapshot refuses a world whose well was built differently` / `directional fields hash exactly as they did before AxisPull existed` (`axis_pull_field_test.cpp`) | Mode + strength are static params; legacy hashes are stable |
| `point pull draws a ball straight at the centre, from any side` / `… fades to the rim and never exceeds its maximum` / `… shrinks to nothing at the centre itself` (`point_pull_field_test.cpp`) | Point is radial in 3D, `min(strength × (1 − d / radius), maxPull)`, still at the centre |
| `braking is what lets a magnet hold the ball it catches` / `braking never turns a body around, however hard` (`point_pull_field_test.cpp`) | The damping term, and its cap |
| `a snapshot taken mid-hold plays on bit for bit` / `a snapshot refuses a table whose magnet was built differently` (`point_pull_field_test.cpp`) | The on / off state is in the blob; the magnet's numbers are static params |
| `a ball hitting the slant gets the slant normal` (`cone_test.cpp`, + apex / base / inside / rotated / groups) | Sphere-vs-cone regions and handle family |
| `a ball falling through a 12x12 field contacts its pins` (`pin_field_test.cpp`) | Pin-field narrowphase, lattice sub-index in contacts |
| `a keep-out AABB holds no pin` / `an occupancy mask punches a hole` (`pin_field_test.cpp`) | Lattice resolution rules shared with `src/core/pin-field.ts` |
| `a pin field steps like the same pins added one cylinder at a time` (`pin_field_test.cpp`) | Field ≡ `addStaticCylinder` loop |
| `four dense fields plus table statics fit without dropping a handle` (`pin_field_test.cpp`, + rotated / groups / capacity / dropout) | One handle per field; family capacity and reset |
| `snapshot rewind reproduces the run bit-for-bit` / `snapshot restores into a freshly built table` (`snapshot_test.cpp`) | serialize → restore → 90 steps: every pose, velocity, hinge angle and contact event identical; the window hits the mover, pins, hinge and sensor |
| `restored manifold does not re-fire Enter for resting contacts` (`snapshot_test.cpp`) | Contact manifold + flush generation survive restore |
| `snapshot refuses a differently built table…` / `…rejects malformed blobs…` (`snapshot_test.cpp`) | `StaticMismatch` / `BadMagic` / `BadVersion` / `Truncated` / `Corrupt`, world untouched |
| `hinge angle uses a libm-independent atan2` (`snapshot_test.cpp`) | Native (glibc) and WASM (musl) hinge maths agree bit-for-bit |
| `state hash: same inputs give the same hash every step` / `… one touched value changes it` / `… restore gives back the original hash` (`state_hash_test.cpp`) | Plunge at impulse 36 (r 0.25, m 1) into a 0.09 pin field: per-step hash identical across worlds and after restore; a one-ulp velocity, a motor target or one extra static changes it |

Parity suite (native Catch2 + compiled WASM bundle):

```bash
RUN_WASM_PARITY=1 npx vitest run tests/wasm-physics-parity.test.ts
# or directly:
node scripts/run-wasm-parity.mjs
```

---

## Kinematic OBB movers and sensor volumes (#383 Slice A)

Table physics (`wasm-owner`) can represent moving platforms and non-impulse
trigger zones without a second physics engine:

```typescript
// Kinematic oriented-box mover (piston, platter, gate). Push a new pose once
// per tick; linear/angular velocity is derived from the pose delta over the
// tick's substeps, and the pose advances substep by substep (#520 row 6), so
// a resting ball is actually launched by a rising piston or carried
// tangentially by a rotating platter — it does not just teleport through it.
const piston = engine.addKinematicMover(
  { x: 0, y: 0, z: 0 },        // position
  { x: 1, y: 0.1, z: 1 },      // half-extents
  { x: 0, y: 0, z: 0, w: 1 },  // rotation quaternion
  0.3,                          // restitution
  0.2                           // friction
)
engine.setNextKinematicTransform(piston, { x: 0, y: 0.05, z: 0 }, { x: 0, y: 0, z: 0, w: 1 })

// Static OBB trigger volume: Enter/Stay/Exit contact events with zero
// impulse and no positional correction. Rides the existing packed contact
// buffer — decoded contacts carry an `isSensor` flag (contact-buffer.ts).
const sensor = engine.addSensorVolume(
  { x: 0, y: 0, z: 0 },        // centre
  { x: 0.5, y: 0.5, z: 0.5 },  // half-extents
)
```

Sphere-vs-OBB and capsule-vs-OBB narrowphase are implemented for movers, and
dynamic boxes meet them through probes (`ShapeContacts.cpp`, #520 row 4);
movers never pair with statics or each other. A tick that runs no substep
leaves its pose push pending for the next one that does.
Sensors are static-position OBBs — Enter/Stay/Exit lifecycle is entirely a
byproduct of `ContactListener`'s existing pair-presence bookkeeping, so a
ball leaving a sensor by teleport (`setBodyPosition`) is handled the same
way as one leaving by velocity.

**Sensors are swept.** The overlap is tested over the segment a body travelled
in the substep (previous pose → end pose), not only at the end pose, so a
volume thinner than a tick of travel is still reported: the pair is Enter on
the step it was crossed and Exit on the next (the listener emits one event per
pair per step). `PhysicsWorld::capturePreviousPositions()` takes the start pose
at the top of `step()` — before kinematic targets land, so a captured ball's
jump is swept — and again after each substep; it is transient and not in the
snapshot. A teleport between steps (`setBodyPosition`) and a single-substep
move longer than `SENSOR_SWEEP_MAX_DISTANCE` (4 m: a toy placing a ball) are
not crossings. Only sensors are swept; solid statics push a body out, so an
end-pose miss there is a real miss, and flipper capsules are not swept.
`BroadphaseGrid::buildPairs` pairs a moved body with the sensors its swept AABB
reaches; `SensorVolume.cpp` finds the nearest approach with a ternary search of
the (convex) distance-to-volume along the segment, shape-agnostic across box,
cylinder and sphere. This is what lets TypeScript consume zone and exit-portal
begin/end contacts instead of sampling a pose each frame — see
[Zone sensors](#zone-sensors).

Every body — dynamic/kinematic RigidBody, static box/capsule, mover, or
sensor — carries a `membership`/`filter` bitmask mirroring `CollisionGroups`
in `src/game-elements/physics.ts` (see `native/src/CollisionFilter.h`; do not
renumber independently of the TS side). Two colliders interact iff each
one's membership intersects the other's filter. Unset masks default to
"collides with everything", so existing callers are unaffected:

```typescript
engine.setCollisionGroups(ballId, CollisionGroups.BALL, COLLIDES_WITH_EVERYTHING)
```

### Adventure geometry

Adventure tracks never build Rapier colliders inline. Every primitive emits an
`AdventureColliderDesc` (`src/adventure/track-collider-descriptors.ts`), and
the list has two consumers: `TrackColliderEmitter` realises it on the active
world sink (Rapier bodies on the dev/degrade path, `WasmBody` pose stores on
the owner path), and `src/game/physics/wasm-adventure-export.ts` walks it into
the C++ engine. A collider's *body* is its own descriptor, or its
`parentIndex` descriptor when attached, and the body's `motion` picks the route:

| Body motion | Collider | C++ |
|-------------|----------|-----|
| `fixed` | box / cylinder / sphere | `addStaticBox` / `addStaticCylinder` / `addStaticSphere` |
| `fixed` | `convexMesh` (prism-pathway's prisms) | `addStaticTriangleMesh`, one-sided, outward winding |
| `fixed` | sensor (any volume) | `addSensorVolume` with its `VolumeShape` |
| `kinematic-position` / `kinematic-velocity` | box / cylinder / sphere | `addKinematicMover` with its `VolumeShape` |
| moving | sensor | none — tested analytically in TS (`sphereTouchesVolume`) |
| `dynamic` | any | unsupported (no track builds one) |

**Moving bodies are posed in TypeScript.** `WasmOwner.driveAdventure(dt)`
advances each moving body once per frame — animated obstacles take the next
pose AdventureMode's animator set, spinning platters and mills integrate their
prescribed angular velocity exactly (`integrateSpin`) — then composes each
collider's body-local pose and pushes it through `setNextKinematicTransform`.
No Rapier exists on this path; the track's `WasmBody` only stores the
committed pose for mesh bindings.

**The ownership gate.** `WasmOwner.syncAdventureTrack()` returns true — the
track is fully owned and its WASM overlap bridge is installed — when every live
descriptor is expressible in C++ and
the track built nothing outside the descriptor path (`markUnexportedCollider`).
Exit portals no longer hold Rapier awake: the portal's cylinder sensor is
exported like any other, and a ball's begin contact with it completes the portal
(see [Zone sensors](#zone-sensors)). Closing a portal retires its descriptors
(`TrackColliderEmitter.retireBody`) so C++ does not keep a sensor for a body
Rapier has removed.

### Zone sensors

Scenario zones, obstacle footprints and exit portals are C++ `SensorVolume`s
filtered to the ball group. Spatial tests live in the engine, next to the
solver; zone *policy* (which zone is current, the debounce, what a zone does)
stays in TypeScript, and camera cuts and score rules never enter `native/`.

| Zone | Volume | Group | Authored by |
|------|--------|-------|-------------|
| scenario zone, obstacle footprint (`registerObstacleZone`), table portal (`registerPortalZone`) | box from `ZoneBounds` (Y defaults to −5…30) | `SENSOR` preset: member of `SENSOR`, filter `BALL` — never `ADVENTURE_GROUP` | `ZoneSensors` (`src/game-elements/zone-sensors.ts`), through `PhysicsApi` / `PhysicsWorldSink` |
| adventure exit portal | the track's cylinder sensor | adventure descriptor default: member of `ADVENTURE_GROUP`, filter `BALL` | the track (`createExitPortal`); `registerPortalBody` only maps it to its zone |

The owner exports `ZoneSensors`' bodies with the table (`GamePhysicsController`
adds `zoneTriggerSystem.getSensorBodies()` to the owner table scope), so on
`wasm-owner` and `wasm-worker` each zone is one `addSensorVolume`. The contact
path is the one every other sensor uses:

```
C++ step ── swept sensor overlap ──► contact buffer (isSensor, Enter/Exit)
   wasm-owner:  PhysicsModule decodes it            ─┐
   wasm-worker: it rides the step-result / shared ring ─┴► EventBus 'wasm:physics:contact'
      ► CollisionDispatcher.onWasmContact ► feedZoneContact
      ► ZoneTriggerSystem.contactBegin / contactEnd ► onZoneEnter / onZoneExit / onPortalContact
```

* **No pose is re-tested in TypeScript.** The sweep makes a zone thinner than
  one frame of travel still report Enter/Exit, and on the worker the contacts
  arrive with the step result instead of being derived from a pose a frame late.
  `ZoneTriggerSystem` has no `update()`; nothing in the frame loop polls a ball.
* **Debounce counts sim steps.** A ball re-entering a zone within
  `ZONE_DEBOUNCE_STEPS` (12 steps, the former 200 ms) of entering it is one
  visit; an exit that soon is held until the window passes (the next zone event
  announces it) or a re-entry cancels it. Another zone is never debounced, so a
  thin zone crossed right after a thin zone still fires. The window reads
  `simClockSteps()`, so a replay debounces as the live run did.
* **Rapier (`rapier` mode)** gets the same zones as Rapier sensor colliders with
  `COLLISION_EVENTS`; their begin/end events take the same route
  (`CollisionDispatcher.processContact`). `wasm-mirror` steps only balls and
  bumpers in C++ and never steps Rapier, so zones do not fire there (neither do
  the other table sensors).
* The debug overlay draws zone volumes like any exported sensor
  (`getDebugColliders`); it reads nothing back and is not a second source of truth.

`tests/zone-trigger-system.test.ts`, `tests/zone-sensor-contacts.test.ts`
(owner and worker transports) and `tests/portal-deactivation-paths.test.ts` pin
the TypeScript side; the swept overlap itself is pinned in
`native/tests/sensor_volume_test.cpp`.

`tests/wasm-owner-adventure.spec.ts` (run in the native-physics CI job) walks
**every** `AdventureTrackType` in the browser and fails on any unsupported
collider, an unowned track, a loaded Rapier module, a non-zero
`lastRapierStepMs`, or a spinning body that did not turn.

---

## Table authoring and WASM-id identity (#412)

The table, the balls, the toys and the adventure tracks are authored through a
narrow physics API — `PhysicsApi`, `PhysicsWorldSink`, `PhysicsBody`
(`src/core/physics-api.ts`) — instead of Rapier types. Rapier satisfies those
interfaces structurally, so the explicit `rapier` mode and the degrade path hand
the real library straight to the same builders and build a byte-identical table.
On the owner path `PhysicsSystem.init()` hands out `WASM_PHYSICS_API` and a
`WasmTableWorld` instead, and never imports Rapier.

**Descriptors.** `WASM_PHYSICS_API`'s `RigidBodyDesc` / `ColliderDesc` /
`JointData` builders only record data (`TableBodyDesc`, `TableColliderDesc`,
Rapier's defaults for anything left unset). `WasmTableWorld.createRigidBody` /
`createCollider` turn them into `WasmBody`s carrying `TableColliderDesc`s.

**Bodies.** A `WasmBody` is either

- *linked* to a C++ rigid body (`WasmBodyLink.id` is its WASM public id): a
  dynamic body whose first collider is a sphere becomes a C++ body the moment
  that collider is attached (balls, multiball, gold swarms), and `WasmOwner`
  links each flipper to its hinged capsule. Reads come from the engine, writes
  go straight to it, and values written since the last step are served from a
  write-through cache, because the C++ transform snapshot only refreshes when
  the engine steps (an impulse shows in `linvel()` at once, as in Rapier); or
- a *pose store* (fixed, kinematic): its colliders are exported below, and a
  kinematic target (`setNextKinematicTranslation`) becomes the pose after the
  step, as in Rapier.

**Runtime body type (#420).** A linked body's Rapier type is a C++ body type.
A toy capturing a ball (`setBodyType(KinematicPositionBased)`) flips the C++
body to `Kinematic` — infinite mass, no gravity, velocity zeroed, pose kept —
and its `setNextKinematicTranslation` / `Rotation` become C++ pose targets on
the ball's WASM id (`setNextKinematicTransform(id ≥ 0, …)`): the step moves the
body onto the target and gives it the pose delta over the fixed tick as its
velocity, so a held ball pushes a passing ball like a wall. A tick without a
target leaves a driven body at rest. Back to `Dynamic` rebuilds mass and
inertia and keeps that last kinematic velocity, so a release carries the
well's motion before the toy's impulse. A kinematic body never collides with
statics or movers (no impulse can pass, and Rapier reports no
kinematic-vs-fixed contact); sensors still see it. A disabled body is frozen
the same way and also drops to collision groups `0/0`; a hinged flipper is
never retyped. `WasmBody.translation()` of a driven body reports its last
target, since the worker's snapshot trails a frame.

Every toy that holds a ball — MagSpin, NanoLoom, Prism Core, Gauss Cannon,
Quantum Tunnel, `BallManager`'s hologram catch and the ball traps — goes
through one driver, `CapturedBall` (`src/core/captured-ball.ts`):
`capture(ball)` → `steer(ball, pose)` each tick → `release(ball, { impulse,
linvel, angvel })`. The toy state machines stay in TypeScript; the body-type
flip and the kinematic integration live in the solver that steps the ball.
`tests/feeder-golden-fixtures.test.ts` replays each feeder's golden FSM on the
Rapier mock and on the owner path (`WasmTableWorld` + the `WasmSimEngine`
fake) with identical impulses; `tests/wasm-owner-capture.spec.ts` captures and
launches a real ball in `wasm-owner` and `wasm-worker`.

Otherwise a linked body keeps C++'s all-groups default, as owner-mode balls
always have. The authored group word is kept on the collider but not forwarded
yet: the adventure chroma masks (`MASK_RED` …) omit `ADVENTURE_GROUP`, so a
coloured ball would drop through ordinary track geometry. Statics carry their
authored groups.

**Export.** `wasm-static-export.ts` walks the descriptors — nothing reads a
Rapier collider:

| Body | Collider | C++ |
|------|----------|-----|
| fixed | box / capsule / cylinder / sphere / cone | `addStaticBox` / `addStaticCapsule` / `addStaticCylinder` / `addStaticSphere` / `addStaticCone` |
| fixed | pin field (`WasmTableWorld.createPinField`) | `addPinField` — one id for the whole lattice |
| fixed | axis-pull well (`WasmTableWorld.createAxisPullField`) | `addForceField` with `mode: 'axis-pull'` — a force field, not geometry; disabling the body gates it through its collision groups |
| fixed | playfield magnet (`WasmTableWorld.createPointPullField`) | `addForceField` with `mode: 'point'` — the same: the body is the switch |
| any | sensor box / cylinder / sphere | `addSensorVolume` |
| kinematic | box / cylinder | `addKinematicMover`, posed each tick from the body's target |
| any | convex hull, kinematic capsule / cone / sphere, unlinked dynamic | reported, not exported |

Export order is deterministic and C++ static ids are index-based, so a
re-export (an adventure track switch, a table edit) hands every collider the
same WASM id. Authored collision groups are applied (`setCollisionGroups`).

**The owner table scope.** `GameObjects.getWasmExportBodies()` names the table
bodies the C++ world simulates: everything with a mesh binding (walls,
slingshots, bumpers, pachinko pins and targets, decoration rails), the lane
rollover sensors and the drain; `GamePhysicsController` adds the ball traps
(funnel cone + chamber sensor, #420) and MagSpin's well (an axis-pull force
field). A machine's magnets are `MagnetBank`'s bodies. Every other authored body — RailBuilder's
rails and guards, the plunger body, the spinner / launcher / gate, the other
four feeders' well geometry, the LCD ground (the owner's ground plane replaces it)
— is recorded but held out, and listed with a reason by `WasmOwner.getTableUnsupported()`. Those
bodies were authored against the Rapier table surface (the LCD ground's top,
y = −0.9), where the ball rolls underneath them; the owner's ground plane is
y = 0, and exported unchanged they close the plunger lane. They join the scope
once calibrated for the owner plane.

**MagSpin's well** is the one feeder already calibrated, by being re-authored rather
than shifted. Its Rapier-era bowl (a floor disc and an eight-wall ring, inner face
at 1.75) is a ghost above Rapier's lower surface; exported unchanged on the owner
plane the ring would shut balls out of the 1.5 capture radius and sit on the
y = 1.0 hold point. So `MagSpinFeeder.createPhysics` builds the bowl only on a world
that cannot author an axis-pull field (`supportsAxisPullFields(world)`: Rapier,
`wasm-mirror`), and on the owner path the well *is* the field: C++ draws idle-state
balls toward the feeder while the TS `checkProximity` capture stays as the confirm
step, so a ball converges into the capture sphere even when the render thread's
(or a worker snapshot's) ball list lags. The field is gated off while a ball is held
or the toy cools down (`syncPullField` → `setEnabled` → collision groups) so it never
fights a release. A bundle without `addAxisPullField` reports the well in
`getTableUnsupported()` and capture works as before, unassisted.

`MAG_SPIN_TUNABLES.pullAcceleration` is a play-feel knob. Measured on the owner table
(at gravity z = −5, before the table steepened to −5.7; ground friction 0.18, the standard ball, `pullRadius` 3.0, 3 s):

| Pull (m/s²) | 0 | 6 | **10 (default)** | 15 | 20 | 30 |
|-------------|---|---|------------------|----|----|----|
| Resting ball captured out to (m) | 1.4 | 1.7 | **1.9** | 2.2 | 2.4 | 2.7 |
| Rolling ball (3 m/s) funnel half-width (m) | 1.4 | 1.6 | **1.6** | 1.7 | 1.8 | 1.9 |

`tests/wasm-owner-magspin-pull.spec.ts` pins the in-game claim: a resting ball 1.7 m out is
captured with the well on and not with it gated off.

**Identity.** `CollisionDispatcher` keys every set on WASM public ids: a ball's
C++ body id, and a static body's first exported collider id. A contact's WASM
id resolves collider → body → key in `WasmOwner.resolveContactId`, the C++
analogue of Rapier's collider-handle → body-handle conversion, and the sets
rebuild whenever ids change (`WasmOwner.getIdEpoch()`: a re-export, a flipper
hinge, a ball spawned or removed).
`WasmMirror.getRapierBody()` is the only WASM-id → Rapier-body map left, for
the mirror parity path. `tests/collision-dispatch-wasm-ids.test.ts` locks the
key space.

**Bundle.** `loadRapier()` (`src/game-elements/rapier-loader.ts`) is the one
runtime import of `@dimforge/rapier3d-compat`. `main.ts` calls
`preloadPhysicsSystem()` (`src/game-elements/physics-preload.ts`), which preloads
the C++ bundle in parallel with engine creation (`preloadWasmPhysicsNow()`) and only
warms Rapier for the explicit Rapier modes, then hands `Game` the resulting
`PhysicsSystem`: `main.ts` / `game.ts` hold no Rapier type
(`tests/boot-graph-rapier-free.test.ts`). The rapier chunk is excluded from
the Workbox precache, and `npm run check:bundle` fails if it is ever precached
or modulepreloaded again.

---

## Joints

World-anchored 1-DOF revolute hinges live in `native/src/HingeJoint.cpp` and are
solved **after contacts** in each `PhysicsWorld` solver iteration so the motor
and the contact manifold do not fight.

```typescript
const hingeId = engine.createHinge({
  bodyId: flipperId,
  worldAnchor: { x: -4, y: -0.25, z: -7 },
  worldAxis: { x: 0, y: 1, z: 0 },   // table flippers match Rapier's Y revolute
  minAngle: PhysicsConfig.flipper.leftLimits[0],
  maxAngle: PhysicsConfig.flipper.leftLimits[1],
})

engine.setHingeMotor(hingeId, targetVel, maxTorque)
const angle = engine.getHingeAngle(hingeId)
```

`WasmOwner` creates one hinge per flipper at `rebuildHandleCaches()`, drives
`setHingeMotor` from the same `InputFrame` / `PhysicsConfig.flipper` rest and
active angles + stiffness/damping as Rapier `configureMotorPosition`. There is
no Rapier world on the owner path (Debug HUD `rapier ms` /
`lastRapierStepMs === 0`); Rapier only exists on the explicit `rapier` override
or the missing-bundle fallback.

The hinge angle is `2·atan2(sinHalf, w)` of the rest-relative rotation, via a
portable `atan2` (HingeJoint.cpp) so native and WASM agree bit-for-bit (#422).

The motor and the two angle limits clamp their *accumulated* impulse over a
substep's solver iterations (#520 row 1): `|motorImpulse| ≤ motorMaxTorque·dt`,
`lowerImpulse ≥ 0`, `upperImpulse ≤ 0`, each iteration applying only the
change. Clamping each iteration's lambda let a saturated motor add
`motorMaxTorque·dt` per iteration, so its strength scaled with
`solverIterations`. The accumulators are zeroed before every substep's
iterations and never snapshotted. A sleeping hinge body is not solved;
`setHingeMotor` wakes it.

Dynamic capsules now report isotropic inertia (averaged cylinder) so the hinge
can apply motor torque. Capsule-vs-capsule collision remains skipped.

Native capsules are authored along local +Y; Rapier flipper cuboids are long on
local +X. `wasm-owner` applies a one-time 90° Z rest rotation, and the authored
flipper `WasmBody` reports the inverse (`WasmBodyLink.rotationOffset`) plus its
pivot (`WasmBodyLink.pivot`), exactly as the Rapier flipper body did. That remap
is shape-axis alignment, not the retired kinematic `syncFlipperProxies` path.

This unblocks #361 Phase 3 (worker + SharedArrayBuffer): flippers no longer
depend on Rapier impulse joints on the main thread.

Kinematic capsules remain available for tests and non-flipper movers; they are
no longer the wasm-owner flipper path.

---

## Kinematic capsule bodies (legacy / tests)

`RigidBodyDesc` includes `shape` (`Sphere` or `Capsule`) and `capsuleHalfHeight`.
Combined with `BodyType.Kinematic`, a caller-driven capsule still imparts
momentum to dynamic spheres (`getInvMass()` is 0). That path is used by Catch2
flicking tests; production flippers use hinges (above).

---

## Phased plan

| Phase | Goal | Status |
|-------|------|--------|
| **0 – Spike** | C++ source + TypeScript wrapper + Vite import path working | ✅ Done |
| **1 – Core API** | PhysicsWorld + RigidBody + Embind bindings | ✅ Done |
| **2a – Geometry** | Static box + capsule colliders; parity tests | ✅ Done |
| **2b – Ownership** | `wasm-mirror` / `wasm-owner` modes; static table export | ✅ Done |
| **2c – Flipper motors** | Native world-anchored hinge + velocity motor; kinematic proxy deleted | ✅ Done |
| **2d – Perf HUD** | Rapier vs WASM vs mirror timing in Debug HUD | ✅ Done |
| **2e – Worker (#361 P1)** | `wasm-worker` + `postMessage` transferables; one-frame lag; no COOP/COEP | ✅ Done |
| **2f – Adventure (#383)** | Movers, sensors, cylinders, spheres, meshes, force fields; every track owned by C++ | ✅ Done |
| **3 – Decision** | Replace, not hybrid: `wasm-owner` is the production default | ✅ Done |
| **4 – Rapier removal (#412)** | Builders author through `PhysicsApi`; `WasmTableWorld` / WASM-id identity; no Rapier module or `World` on the owner boot; rapier chunk lazy and out of the PWA precache | ✅ Done |
| **5 – Worker parity (#414)** | Worker commands for mesh / box body / force field; SAB snapshot transport gated on isolation | ✅ Done |

---

## World snapshots (#422)

`native/src/Snapshot.{h,cpp}` adds `PhysicsWorld::serialize()` / `restore()`:
a flat run of little-endian 32-bit words (float32 bit patterns, int32/uint32;
u64 counters as lo, hi) with an explicit magic (`PBSN`), version word and
total length.

| In the blob | Not in the blob |
|-------------|-----------------|
| Step counter, accumulator, world params (gravity, rolling resistance, …) | Static geometry — only its **hash + per-family counts** |
| Handle table (public-id counter, generations, dense bindings) | The packed transform / contact buffers (derived) |
| Every `BodyStore` SoA column: pose, velocity, spin, force, mass / inertia, material, type, shape, sleep flag + counter, group masks | The optional per-event contact callback |
| Hinges (rest pose, anchors, limits, motor target / torque) | |
| Pending kinematic-body targets and last tick's driven bodies | |
| Per-static group masks, mover poses + velocities, force-field vectors / enables | |
| Contact manifold (pairs touching at the last flush) + flush generation | |

`restore()` decodes into scratch copies and validates (magic, version, length,
static hash + counts, handle ↔ dense consistency, enum ranges) before a single
member changes, so any status but `Ok` leaves the world as it was. A snapshot
of a differently built table is refused with `StaticMismatch` — rebuild the
table, then restore; rigid bodies (and their public ids) are replaced
wholesale.

The static content hash is **order-independent** (`SNAPSHOT_VERSION` 2,
#464 item 2): every static item gets its own FNV-1a 64 digest (a mesh's
digest covers its triangles), and each family folds its digests sorted, so
two tables holding the same statics hash equal however the `add*()` calls
were ordered. Handles still follow insertion order. The per-static runtime
state in the blob (group masks, mover poses, force-field vectors) is written
and read in that same content-sorted order, so a restore lands it on the
equal-content items of a table built in another order. Version-1 blobs carried
the insertion-order hash and are refused as `BadVersion`. On success the transform buffer is re-scattered and the contact
buffer is empty until the next step.

Bit-exactness: contact events are emitted in `ContactKey` order (pair key, then pin index) within each phase
(the manifold maps iterate in hash order, which a restore does not reproduce),
and the hinge angle uses a portable `atan2` built from correctly rounded IEEE
ops, because glibc's and musl's `atan2f` differ by an ULP. With that, the
native build and the WASM bundle serialize the same scene to **identical
bytes** — `npm run test:wasm-parity` compares them against the fixture
`snapshot_test.cpp` writes (`PACHINBALL_SNAPSHOT_FIXTURE`).

Embind / TS surface (`WasmPhysicsEngine`, `WasmSimEngine`):

```typescript
const bytes = engine.serializeSnapshot()        // Uint8Array copy, or null (old bundle)
const status = engine.restoreSnapshot(bytes)    // WasmSnapshotStatus: Ok 0, BadMagic 1, BadVersion 2,
                                                // Truncated 3, StaticMismatch 4, Corrupt 5, Unsupported -1
engine.getStaticContentHash()                   // '0123456789abcdef'
engine.getStateHash()                           // '0123456789abcdef', or null (old bundle)
```

`getStateHash()` (#459) is FNV-1a 64 over exactly the words `serialize()`
writes after its header, prefixed with `SNAPSHOT_VERSION` and the static
content hash and followed by each live hinge's angle and the insertion order
of every static family. That last part is what the static hash ignores: static
ids in contacts and the solve order follow insertion, so an equal-content
table built in another order restores a blob but does not step identically,
and its state hash says so. Equal hashes step identically, so a headless
verifier (#444) compares hashes and only fetches a blob on a mismatch. `npm run test:wasm-parity` requires the bundle's hash for
the `state_hash_test.cpp` plunge scene to equal the native one
(`PACHINBALL_STATE_HASH_FIXTURE`), and a restore to give the pre-serialize hash
back. It moves whenever the snapshot payload does, i.e. on every
`SNAPSHOT_VERSION` bump. Every NaN it reads is hashed as the canonical quiet
NaN (see "Input contract" below), so the hash never depends on a build's NaN
payload.

On `WasmSimEngine` both are `Awaitable`: in-process engines answer
synchronously, the worker client with a promise (#441).

### Over the worker

`serializeSnapshot` / `restoreSnapshot` / `getStateHash` are `PhysicsWorkerCommand`s carrying a
`requestId`, so they ride in the **ordered** command batch and take effect
exactly where they were issued — after every earlier mutator, before the
frame's `step`. The worker answers each with a `snapshot-reply` (blob
transferred, status, static hash, step count, state hash), posted after the batch and
before that batch's step result. No second SharedArrayBuffer, no
`Atomics.wait`; the pose seqlock is unchanged. Off the hot path: replay
capture, spectate, debug.

A restore replaces bodies and hinges with their recorded public ids, so on
send the client adopts the blob's id counters (`readSnapshotIds`,
`WasmIdShadow.adoptCounters`) and step count, discards contacts queued from the
world being replaced, and ignores step results until the reply lands; a
refused restore puts the counters back. The worker rebuilds the hinge set it
publishes from the restored blob. `getStaticContentHash()` on the client is
the value from the last reply (null before the first) — `applyReplaySnapshot`
then lets C++ refuse a different table itself.

Replays use all of this through `src/replay/replay-snapshot.ts` — see
`docs/ASYNC_CHALLENGES_EPIC.md`.

---

## Memory model

- Emscripten allocates a single contiguous `ArrayBuffer` (WASM heap).
- `ALLOW_MEMORY_GROWTH=1` allows the heap to grow dynamically.
- Initial heap is 16 MB (`INITIAL_MEMORY=16777216`).
- `PhysicsWorld::delete()` must be called when the world is disposed to
  release C++ memory back to the WASM heap.
- `WasmPhysicsEngine.dispose()` calls `world.delete()` automatically.

### Worker transport (#361, #414)

`wasm-worker` instantiates `PhysicsModule` inside a Dedicated Worker
(`src/wasm/physics-worker.ts`). The main thread never blocks: it queues
commands, and each `step()` first reads whatever the worker last published,
then posts the frame's command batch. Visuals therefore trail by one physics
frame. Idle preload warms the worker instead of compiling the module on the
main thread. The worker was the default on a cross-origin-isolated page from
#439 until #444 made it opt-in (verified runs need the in-process owner);
`startPhysicsWorker()` (`src/wasm/physics-worker-boot.ts`) owns the `init` /
`ready` handshake for both the prewarmed and the cold worker, and settles it
false (terminating the worker) on an `error` reply, a Worker `error` /
`messageerror` event, or `WASM_PHYSICS.workerReadyTimeoutMs`.
`-pthread` / `PROXY_TO_PTHREAD` stay unused — the C++ world is
single-threaded *inside* the worker, and its WASM memory is not shared.

**Commands (main → worker)** are the tagged `PhysicsWorkerCommand` union, one
ordered `postMessage` batch per frame. Keeping a single ordered channel means a
`createBody` can never be overtaken by the `applyImpulse` that names it. Mesh
vertex / index arrays are copied at enqueue and transferred, not cloned.
Handles are allocated on the main thread by `WasmIdShadow`, which mirrors every
native id range (bodies, hinges, and the static families -1000 … -8000).

**Snapshots (worker → main)** take one of two transports, chosen by
`isCrossOriginIsolated()` (`src/config/physics.ts`):

| | Cross-origin isolated | Not isolated (file://, embeds, header misconfig) |
|---|---|---|
| Transforms + hinge angles | Copied from HEAP into a SharedArrayBuffer under a seqlock | Copied into new `ArrayBuffer`s, transferred on `step-result` |
| Contacts | SPSC ring in the same buffer (exactly once, in order) | Same `step-result` message |
| Per-step allocation | None on either side (reader ping-pongs two staging buffers) | Three `ArrayBuffer`s per step |

The client asks for shared transport with `use-shared-transport`; the worker
allocates the buffer (it knows the slot count) and posts `shared-attach`. When a
step outgrows the buffer — body ids are never reused, so transform slots only
grow — the worker allocates one with doubled capacity and posts `shared-attach`
again *before* writing to it; the client drains the old contact ring and then
switches, so contact order survives. Past 64 MB, or if the client rejects the
layout version, that step falls back to `step-result`. A snapshot older than one
already applied is discarded (`staleSnapshots`).

`PhysicsWorkerClient.getTransportStats()` reports the active transport and
counts shared reads, `step-result` messages, attaches and stale snapshots;
`tests/wasm-worker-adventure.spec.ts` asserts `postMessageSnapshots === 0` when
isolated.

#### Shared snapshot layout (v1)

Defined in `src/wasm/physics-shared-layout.ts`; bump `SHARED_LAYOUT_VERSION`
when anything below moves. All words are 4 bytes, little-endian.

| Words | Type | Content |
|-------|------|---------|
| 0 | Int32 | `MAGIC` = `0x4c534250` ("PBSL") |
| 1 | Int32 | `VERSION` = 1 — the reader refuses any other |
| 2 | Int32 | `SEQ` — seqlock counter; odd while the worker is publishing |
| 3 | Int32 | `STEP_COUNT` of the published snapshot |
| 4 | Int32 | `TRANSFORM_FLOATS` in use |
| 5 | Int32 | `HINGE_COUNT` in use |
| 6 | Int32 | `CONTACT_HEAD` — advanced only by the main thread |
| 7 | Int32 | `CONTACT_TAIL` — advanced only by the worker |
| 8–10 | Int32 | Capacities: transform floats, hinge entries, contact records |
| 11 | Int32 | `PUBLISH_COUNT` |
| 12–15 | Int32 | Reserved |
| 16–17 | Float32 | `alpha`, worker `stepMs` |
| 18–19 | Float32 | Padding |
| 20… | Float32 | Transforms, `TRANSFORM_STRIDE` (16) per body slot |
| … | Float32 | Hinges: `id, angle` per entry |
| … | Float32 | Contact ring: (capacity + 1) × `CONTACT_STRIDE` (12) |

Transforms, hinges and the scalars are latest-wins: the reader copies them into
its own staging buffers and keeps the copy only if `SEQ` was even and unchanged
across it; otherwise it keeps the previous snapshot for another frame rather
than retrying. Nobody calls `Atomics.wait` or `Atomics.notify` — the main thread
polls once per `step()`, and the worker is driven by the command batch.

A world step that runs no substeps (a frame shorter than the fixed timestep)
publishes no contacts: native only refreshes its contact buffer when it
substeps, so re-reading it would deliver the previous step's contacts twice.
The in-process engine applies the same rule.

---

## Debugging

- Use `npm run build:wasm:debug` for `-O0 -g -gsource-map` and `ASSERTIONS=2`.
- Debug installs copy `PhysicsModule*.map` into `public/wasm/` for browser
  DevTools. Release and RelWithAsserts never ship maps into `public/wasm/` or
  production `dist/`.
- Use `npm run build:wasm:assert` for CI-style `-O3` + `ASSERTIONS=1` without
  full debug cost.
- The `Debug HUD` (`src/game-elements/debug-hud.ts`) shows WASM vs Rapier step
  timing when a WASM physics mode is active, and how many table colliders the
  owner is not simulating (`wasm unexported`; the list with reasons is
  `game.physicsController.getTableUnexported()`).
---

## C++ development without Emscripten

The `CMakeLists.txt` supports a **native (non-Emscripten) build** that
produces a static library `pachinball_physics_native` and a Catch2 test
executable for unit-testing the C++ logic directly:

```bash
npm run test:native
```

Prerequisites: CMake ≥ 3.25 and a C++17 compiler (g++ or clang). No
Emscripten required. Catch2 v3.7.1 (pinned to its commit SHA) is fetched on
the first configure unless an installed Catch2 3.x is found
(`FIND_PACKAGE_ARGS 3`).

| CMake option (native tree) | Default | Effect |
|----------------------------|---------|--------|
| `PACHINBALL_BUILD_TESTS` | `ON` | `OFF` skips Catch2 entirely — no network on configure (`npm run compile-db -- -DPACHINBALL_BUILD_TESTS=OFF` works offline; `check:compile-db` then skips the `native/tests` TUs with a warning) |
| `PACHINBALL_SANITIZE` | `OFF` | `-fsanitize=address,undefined,float-cast-overflow -fno-sanitize-recover=all -fno-omit-frame-pointer` on the library and the tests. `float-cast-overflow` is outside both compilers' `undefined` group, so it is named; CI runs this tree with clang |
| `PACHINBALL_UNITY_BUILD` | `OFF` | Unity-builds `pachinball_physics_native` (library only — the test files each define their own helpers). `compile-db` forces it `OFF`; `check:compile-db` rejects `unity_*.cxx` entries. Keep file-scope constants unique per TU or in `SolverConstants.h` |
| `PACHINBALL_CCACHE` | `OFF` | Uses `ccache` as `CMAKE_CXX_COMPILER_LAUNCHER` when found (both trees); warns and builds without it otherwise |
| `PACHINBALL_FUZZ` | `OFF` | Clang only. Builds `fuzz_snapshot_restore` and `fuzz_command_stream` from `native/fuzz/`: `-fsanitize=fuzzer-no-link` (coverage) on the library, `-fsanitize=fuzzer` (libFuzzer's `main`) on each target. `npm run fuzz` configures `native/build-fuzz` with it, `PACHINBALL_SANITIZE=ON`, tests off, at `-O1` |

```bash
npm run test:native:release  # native/build-release, -O3 — the golden traces must match the Debug tree
CXX=clang++ npm run test:native:san  # native/build-san at -O1, PACHINBALL_SANITIZE=ON, ASan + UBSan + float-cast-overflow, any report fails
npm run compile-db && npm run lint:native  # clang-tidy over native/src + native/fuzz; any diagnostic fails
CXX=clang++ npm run fuzz             # both libFuzzer targets, 60 s each (--seconds N, --only <target>)
```

The sanitizer tree builds at `-O1 -fno-omit-frame-pointer` (#520 §5): ASan's
recommended level, and nearer the optimised code that ships than `-O0`. The
golden traces are the same constants there as at `-O0` and `-O3`.

### Fuzzing (#520 §5)

`fuzz_snapshot_restore` feeds `restore()` the bytes a replay verifier would
receive. For each input it builds a table with the blob's own per-family static
counts and patches the blob's static hash to that table's, so a real tape's
frame-0 snapshot (the seed corpus, from `tests/replays/*.json`) decodes all the
way through and mutations land in the bodies, hinges and manifold. It aborts
when a refused restore changes the world, when a restored world will not
restore its own snapshot or re-serialises to different bytes, or when a fresh
world and one with history step the same blob to different state hashes.

`fuzz_command_stream` decodes the input as a stream of `PhysicsWorkerCommand`
types (the worker recovery log's vocabulary) with table-scale arguments; the
entry points that sanitise their input are also fed NaN, ±inf and arbitrary
bits. At every `SerializeSnapshot` the world must restore its own blob, a
refused `RestoreSnapshot` must leave it untouched, and the same stream run in a
second world must end in the same bytes and hash. Its first minute found a
hinge limit of 2.3e24 rad spinning a blade until its rotation overflowed to
`(0, 0, 0, 0)`; both halves of that are now rows of the input contract below.

```bash
./native/build-fuzz/fuzz_snapshot_restore native/build-fuzz/artifacts/<finding>   # reproduce
PACHINBALL_FUZZ_TRACE=1 ./native/build-fuzz/fuzz_command_stream <finding>         # + the ops it ran
```

This lets you iterate on solver logic with fast compile times using your
native compiler before re-running the full Emscripten build.

### Golden traces (numeric drift)

`native/tests/golden_trace_test.cpp` hashes three deterministic scenes (a full
table, fast balls, sleep) — every contact event plus a `serialize()` blob every
15 frames — and compares against committed constants. A build-only or
refactor-only change must leave all three untouched; a change that is meant to
move the numbers updates the constants it moves and names them (old → new) in
its commit message, so drift is always attributable to one commit. The
constants are identical at `-O0` and `-O3`, with g++ and clang, on x86-64 and
aarch64 (`native_release_ctest`, `native_arm64_ctest`).

```bash
PACHINBALL_PRINT_GOLDEN=1 ./native/build-native/physics_world_test "[golden]"
```

### Solver correctness (#520 §1)

The rows of #520 §1 that move numbers, each with a failing-before test in
`correctness_520_solver_test.cpp` / `shape_contacts_test.cpp`, and each
re-recorded the golden traces and replay tapes it moved:

| Row | Behaviour now | Was |
|-----|---------------|-----|
| 1 | Hinge motor / limits clamp the impulse accumulated over a substep (see [Joints](#joints)) | Clamped per iteration: a saturated flipper was `solverIterations`× as strong |
| 3 | `BodyView` setters, forces and impulses leave the sleep state alone; the API (`applyImpulse`, `setVelocity`, `setBodyPosition`, …, `setHingeMotor`, `setBodyType`) wakes the body it touches, and a gravity change, `setCollisionGroups`, `clearStaticGeometry` and `removeRigidBody` wake every body. Sleep is tested after the solve, per contact island (dynamic bodies that touched this substep sleep together), and a body put to sleep has its velocity, spin and force zeroed. A kinematic body wakes a sleeper only while it moves; a moving mover wakes the sleepers it reaches. A sleeper's contacts stay in the manifold (Stay, impulse 0) while what it touches cannot have moved — a static, a parked mover, another sleeper — and a contact with an awake body or moving mover that is no longer observed wakes it | Every solver impulse woke its body and the test ran on post-integration velocity, so nothing resting under gravity slept |
| 4 | Capsule and box bodies meet every static family through probes (`ShapeContacts.cpp`): a capsule as spheres at its ends and at its point nearest the static; a box by its corners, its point nearest the static's core, the core sunk into it, and the static's features inside it (cylinder caps / rims, cone apex / rim). Boxes keep corner probes for planes, boxes and triangles | A capsule met boxes, capsules, planes and triangles as a sphere at its centre and skipped cylinders, spheres, cones, pins; a box met capsules and movers as a sphere and skipped the rest |
| 6 | A mover / kinematic body's pose push spans every substep of its tick: velocity over the whole tick, pose interpolated per substep (`placeKinematicPoses`) | Pose jumped before the first substep, velocity over one fixed step |
| 7 | Manifold keyed by `ContactKey` = (pair, pin index) | Keyed by pair: a pin field was one contact |
| 11 | Planes carry a restitution (`addStaticPlane(…, friction, restitution)`, default 1), combined by `min` for spheres and boxes | Spheres ignored the plane's; boxes met a hard-coded 0.4 |
| 14 | 3D cubic-cell broadphase; static boxes, sensors and movers cover their rotated AABB | XZ hash (over-paired stacked geometry) with unrotated box extents (missed yawed walls near their ends) |

Known open: 4 PGS iterations do not settle a 3-ball stack (its top balls keep
sinking at ~0.1 m/s), so it does not sleep — the warm-started solver of #520
slice 3.

### Input contract: UB, NaN and capacity (#487 slice 1a)

Verified scores replay a world from untrusted input, so the engine has no
undefined behaviour and no build-dependent result on *any* input. Every rule
below is the identity on finite, in-capacity, in-range input — the golden
traces did not move when they landed — and changes behaviour only where the
old code hit UB, aliased a handle, or exposed a platform-dependent NaN.

| Input | Behaviour | Test |
|-------|-----------|------|
| The 1001st triangle mesh or force field | Refused like every other static family: `STATIC_HANDLE_OVERFLOW`, `getDroppedStaticCount()` +1, no triangle reaches the table (it used to be handed `-7000` / `-8000`, the next family's first id). `WasmIdShadow` mirrors the cap | `meshes and force fields reject the 1001st entry without aliasing` |
| A force-field / pin-field id above its base (`INT_MAX`, `STATIC_HANDLE_OVERFLOW`, another family's id) | Range-checked before `BASE - id`, so no signed overflow; a no-op / `-1` as before | `field ids at the integer limits are rejected and never decoded` |
| A broadphase coordinate that is NaN, ±inf or past ±1e8 cells | `cellX` / `cellZ` clamp to `±CELL_COORD_LIMIT` (1e8 cells, 44,000 km) before the cast; NaN goes to cell 0. Not clamped to the grid extent, so no playfield body changes cell | `broadphase_test.cpp` |
| `WorldParams::maxSubsteps` NaN or outside [1, 64] | NaN → the default 8; everything else clamped to [1, 64]. Applied in the constructor (stored sanitised) and again at the cast in `step()` (a restored snapshot keeps its params bit for bit) | `maxSubsteps is validated at the boundary` |
| A whole `WorldParams` from JS (`new PhysicsWorld(params)`, #520) | `sanitizedWorldParams` in the constructor: every field `worldParamsValid` would refuse (non-finite gravity, a timestep outside (0, 1], negative or non-finite rolling resistance / sleep thresholds, negative sleep frames) takes its `WorldParams{}` default, `solverIterations` is clamped to [1, 64]. The identity on valid params. JS spreads `defaultWorldParams()` first: an Embind value object needs every field | `a world built from params keeps the valid ones…`, `wasm PhysicsWorld(WorldParams)` (parity) |
| A plane restitution (#520 row 11) | Non-finite or negative → `PLANE_DEFAULT_RESTITUTION` (1): it feeds a `min`, where a NaN is build-dependent | `a non-finite or negative plane restitution…` |
| A dynamic body whose position, rotation, velocity or angular velocity is not finite | Frozen after integration (before the broadphase and solver see it) and again after the solve: back to its substep-start pose (origin / identity if that was not finite), velocities and forces zeroed, asleep via the existing active flag. Recorded as `NaNQuarantine{bodyId, step, substep}` (`lastNaNQuarantines()`, Embind `getNaNQuarantineCount()` / `getNaNQuarantineBodyId(i)`), not in the contact buffer. The engine only freezes; the game decides what the ball means | `a NaN body is quarantined…`, `a body created at a non-finite pose…` |
| `step(rawDt)` with a negative, NaN or −inf `rawDt` (#520 row 9) | A zero-length tick. A negative dt used to drive the accumulator below zero for good; NaN read as a full `1/30` s tick | `a negative rawDt cannot…`, `a NaN rawDt is a zero-length tick…` |
| Accumulated time past one capped tick (#520 row 9) | Clamped to `maxAccumulator(params)` = `fixedTimestep · ⌊maxSubsteps⌋` after the substep loop. Only a world whose cap is below the `1/30` s one call adds (never the defaults, 8 · 1/60) reaches it; the debt used to grow without bound | `the accumulator stays within maxSubsteps fixed steps` |
| A snapshot blob, every column (#520 row 8) | `restore()` refuses (`Corrupt`, world untouched) an accumulator outside `[0, maxAccumulator]` (NaN froze the world, +inf ran every substep of every tick); any non-finite body float; a non-unit body rotation; a body radius / half-extent outside `[0, 10]` m; an inverse mass or inertia that differs from the one re-derived from (type, shape, mass, dimensions); a hinge whose id is out of order or ≥ `nextHingeId`, whose body is not in the blob, or with a non-finite anchor, non-unit axis or rest rotation, a limit past ±π, a negative motor torque or a non-positive Baumgarte factor; a non-finite or non-unit kinematic target, a repeated target or driven id; a non-finite mover pose / velocity or force-field vector; a manifold out of `ContactKey` order (pair, then pin index) or with a negative pin index. Each is what a world's own setters can store, so a world's own snapshot always restores (`fuzz_command_stream` checks it at every serialize). Manifold floats are not checked: they only feed Exit events, never the solver | `restore refuses…` (five cases) |
| An int → enum at the Embind boundary, or an unnamed enum in a descriptor (#520 row 10) | `Boundary.h`: `bodyTypeFromInt` / `shapeFromInt` / `volumeShapeFromInt` / `forceSpaceFromInt` and the core's `sanitized()` map anything unnamed to the default it already behaved as (`Dynamic`, `Sphere`, `Box`, `World`, `Directional`). A bare `static_cast` to a `uint8_t`-backed enum truncated (258 → `Box`) and kept unnamed values, which the snapshot decoder then refused. Sanitise, not refuse: a refused create would skip an id `WasmIdShadow` already handed out. `setBodyType` ignores an unnamed type, as its binding does | `int → enum conversions…`, `a body built from an out-of-range enum…`, `an out-of-range volume shape or force space…` |
| A rotation entering the engine (#520 row 10) | `sanitizedRotation`: within `1e-4` of unit length (any caller's float32 rounding) it is kept bit for bit; otherwise normalised (scaled by its largest component first), zero or non-finite → identity. Applied to `setBodyRotation`, static boxes / capsules, movers, sensors, force fields and kinematic targets; cylinders, cones and pin fields already normalised unconditionally and still do. `Quat::rotate` is Rodrigues' formula, which skews and scales a non-unit input | `a non-unit static box rotation…`, `a zero or non-finite rotation…` |
| A plane normal (#520 row 10) | Normalised the same way; zero or non-finite (or a non-finite distance) is refused and counted in `getDroppedStaticCount()` — a plane has no handle, so refusing it desyncs nothing. `(0, 2, 0)` sank a ball to half its radius | `a non-unit plane normal…`, `a plane with no direction…` |
| A non-finite runtime value that is never quarantined (#520 row 10) | Ignored: `setGravity`, `setRollingResistance` (also `< 0`), `setForceFieldVector`, a kinematic target's position (`setNextKinematicTransform` drops the push). A mover's start pose and a field's vector at creation fall back to the origin / zero. `createHinge` falls back per field (anchor → body position, axis → +Y, NaN limit → ±π, non-finite motor → 0, Baumgarte → 0.2) and clamps limits to ±π; `setHingeMotor` zeroes a non-finite target or torque | `non-finite gravity or rolling resistance…`, `a hinge limit past ±π…` |
| A dynamic body whose rotation is finite but not unit (#520 row 8) | Quarantined like a NaN one: a quaternion that overflows in `integrate()` normalises to `(0, 0, 0, 0)`, which the finite check let through | `an angular velocity that overflows the rotation…` |
| A NaN anywhere the hash reads | `SnapshotHasher::f32` hashes every NaN as `0x7FC00000`, so payloads (which differ between WASM engines and native) never reach `getStateHash()` / `staticContentHash()`. `SnapshotWriter::f32` keeps the raw bits; `-0.0f` is not canonicalised. `run-wasm-parity.mjs` checks a `0xffffffff`-payload native world against the bundle's | `state hash: writes the NaN quarantine parity fixture` |

`droppedStatics_` stays part of `staticContentHash()`, as it was for every
family: two tables that refused a shape hash differently from two that did
not, but never by what the refused shape was.

### Language Server & IDE Tooling (`compile_commands.json`)

CMake sets `CMAKE_EXPORT_COMPILE_COMMANDS ON`. `npm run compile-db` configures
`native/build-native` (Debug, no build, never Emscripten) and writes
`native/build-native/compile_commands.json` (gitignored); `npm run test:native`
runs it first. Root `.clangd` sets `CompilationDatabase: native/build-native` so
clangd indexes `native/src/**` without a symlink. Run `compile-db` once after clone
so the database exists, and again after adding a `.cpp`.

`npm run check:compile-db` verifies the database: every `native/src` and
`native/tests` TU present, exactly one `-O` level per TU, no `em++` entries, no
unity batches, and no stray `compile_commands.json` at the repo root or `native/`.

`bindings.cpp` is Emscripten-only, so it is not in that database. Every
`npm run build:wasm*` writes a machine-specific `native/src/.clangd`
(gitignored, absolute paths from `em-config CACHE`). Its `If: PathMatch:
bindings\.cpp` block adds `--target=wasm32-unknown-emscripten`, the SDK sysroot
and `include/compat`, and clangd merges it with the root `.clangd`. A committed
config cannot expand `$EMSDK`. Check it with the SDK's own clangd:

```bash
$EMSDK/upstream/bin/clangd --check=native/src/bindings.cpp   # "All checks completed, 0 errors"
```

---

## CI Workflows

The GitHub Actions workflow (`.github/workflows/native-physics.yml`) runs every job on each push to `main`
and on manual dispatch. On a pull request it runs them when a covered path changed (the list is in the
`changes` job), and `Native Physics result` reports either way ([TESTING.md](TESTING.md#the-deploy-gate)):

| Job | Status | Tools | What it checks |
|-----|--------|-------|----------------|
| `native_ctest` | **BLOCKING** | cmake, g++ | `npm run test:native` (Catch2), `check:compile-db`, `check:wasm-docs` |
| `native_release_ctest` | **BLOCKING** (since #519) | cmake, g++ | `npm run test:native:release` — the same Catch2 suite at `-O3`; the golden traces must not move with the optimisation level |
| `native_arm64_ctest` | **BLOCKING** (since #519) | cmake, g++ on `ubuntu-24.04-arm` | `test:native` and `test:native:release` on aarch64, where an unchecked `a*b+c` would fuse into FMA |
| `sanitizer_ctest` | **BLOCKING** | cmake, clang-18 + compiler-rt | `CXX=clang++-18 npm run test:native:san` — ASan/UBSan + `float-cast-overflow` Catch2, no recovery (`CMAKE_BUILD_TYPE=Debug` at `-O1`) |
| `native_tidy` | **BLOCKING** (#520) | cmake, g++, clang-tidy-18 | `compile-db`, then `CLANG_TIDY=clang-tidy-18 npm run lint:native` — `native/.clang-tidy` over `native/src` (not `bindings.cpp`) and `native/fuzz`, every diagnostic an error |
| `fuzz` | **BLOCKING** (#520) | cmake, clang-18 + compiler-rt | `CXX=clang++-18 npm run fuzz` — `fuzz_snapshot_restore` and `fuzz_command_stream`, 60 s each under ASan + UBSan; findings uploaded as `fuzz-findings` |
| `wasm_parity` | **BLOCKING** | emsdk (`.emsdk-version`) | `print:wasm-flags` then Release + RelWithAsserts + `test:wasm-parity` |

Every job that installs Emscripten (`wasm_parity` and `replay_goldens` here,
`e2e-preview` in `ci.yml`, the nightly) goes through
`.github/actions/setup-emsdk`: the version in `.emsdk-version` from the emsdk
commit in `.emsdk-commit`, never `latest` or a moving branch, under the cache
key `emsdk-<os>-<arch>-<hash of both pins>`. Bumping a pin is the only way the
toolchain changes, and it re-runs parity and the golden traces. x64 jobs run on
`ubuntu-24.04`, not `ubuntu-latest` (26.04 since 2026-11-12, where Playwright
1.57 cannot install Chromium's dependencies).

`native_ctest` runs in ~15 seconds without requiring Emscripten and gates PRs against C++ logic regressions. Additionally, `tests/embind-surface.test.ts` asserts that TypeScript interface definitions (`src/wasm/wasm-types.ts`) match the exported Embind surface (`native/src/bindings.cpp`), and `tests/wasm-worker-api-parity.test.ts` (Vitest, no WASM) fails when a mutating Embind function is not wrapped on `WasmPhysicsEngine`, or a mutating engine method has no `PhysicsWorkerCommand` and is not on its tracked-gap list. `tests/physics-worker-command-manifest.test.ts` checks the checked-in manifest `tests/fixtures/physics-worker-commands.json` against both `bindings.cpp` and the `PhysicsWorkerCommand` union: every embind `PhysicsWorld` method names its command or an exemption with a reason (#459).

There is no commit-message skip: a skipped job would leave `main` looking deployable unchecked.

- **Local without emcc:** `npm run build:wasm` exits 0 with a skip message;
  the WASM CI job fails explicitly if `emcmake` is missing or artefacts are absent.
