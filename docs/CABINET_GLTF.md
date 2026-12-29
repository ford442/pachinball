# Cabinet glTF Pipeline

All four cabinet shells (classic, neo, vertical, wide) load from **glTF 2.0** (`.glb`) with a procedural fallback. Playfield colliders stay **code-authored / WASM descriptors** — never mesh-collide high-poly art.

## Asset layout

```
public/models/cabinet/<preset>/simple.glb  # LOW tier (and fallback) — preset ∈ classic | neo | vertical | wide
public/models/cabinet/<preset>/high.glb    # MEDIUM / HIGH
public/models/inserts/prism-core/{simple,high}.glb
public/models/inserts/mag-spin/{simple,high}.glb
public/models/inserts/nano-loom/{simple,high}.glb
```

Every file above is committed. The shipped files are the generator's box
placeholders (a few KB each), sized from each preset's `width` / `depth` /
`sideHeight` / `backboxZ`. `tests/cabinet-gltf-assets.test.ts` fails if a
preset or insert points at a file that is missing, is not a GLB, exceeds the
budget below, or (for shells) drifts more than ±4 units from its preset.

Regenerate placeholders:

```bash
npm run models:cabinet-placeholders
npm run models:insert-placeholders
```

## LOD + QualityTier

| QualityTier | URL used |
|-------------|----------|
| `LOW` | `simpleUrl` only (never fetches high) |
| `MEDIUM` / `HIGH` | `highUrl`, then `simpleUrl` on failure |

Configured on each preset (`CLASSIC_CONFIG.gltf`, `NEO_CONFIG.gltf`, `VERTICAL_CONFIG.gltf`, `WIDE_CONFIG.gltf` in `src/cabinet/cabinet-presets.ts`). Each block sets `loadTimeoutMs: 15_000`; a timed-out, missing or corrupt file falls back to that preset's procedural builder.

## Load budgets (targets)

| Asset | Size budget | Cold load (local Vite) |
|-------|-------------|-------------------------|
| `simple.glb` | ≤ ~1.5 MB | ≤ 2 s desktop / ≤ 4 s mid mobile |
| `high.glb` | ≤ ~8 MB | same window when selected |

Measure:

1. Chrome DevTools → Network → filter `.glb` → size + timing.
2. Or wrap load with `performance.now()` around `loadCabinetGltf` / SceneLoader.

Menu shows a progress overlay during the boot (classic) load; **Start** stays disabled until the cabinet resolves (glTF **or** procedural fallback).

## Physics alignment

- Cabinet glTF is **visual-only** (`isPickable = false`).
- Ball containment remains [`src/objects/object-walls.ts`](../src/objects/object-walls.ts).
- World frame must match the procedural origin (`panelZ ≈ 5`, dims from each `CabinetPreset` — classic: width 32, depth 44, sideHeight 20; neo 30×42×18; vertical 26×38×22; wide 38×48×20).
- Soft AABB check: set `window.DEBUG_CABINET_ALIGN = true` before load to log bbox vs preset.

## Blender → glTF checklist

1. Unit scale: **1 Blender unit = 1 game unit**; apply scale/rotation (`Ctrl+A`).
2. Export **glTF 2.0 Binary (`.glb`)**.
3. Y-up, −Z forward (Babylon default glTF orientation).
4. Do **not** embed cameras or lights: the light rig (`src/game/light-plan.ts`) is every light the table has. A cabinet that should glow does it with an emissive material.
5. Keep exterior extents within ~4 units of `CabinetPreset` dims.
6. **Node names** (substring contracts used by theme code):

| Purpose | Name must include |
|---------|-------------------|
| Neon trim | `Neon`, `Glow`, or `LightBar` |
| Decor / side accents | `Detail`, `Plate`, `Grille`, `Circuit`, `Inset`, or `Accent` |

Examples: `cabinetNeonMarquee`, `cabinetLightBar`, `cabinetSidePlateDetail`.

7. The backbox display sits on the head. Name the head mesh `cabinetBackbox` and the screen is centred on
   its front (−Z) face; leave it out (as the placeholders do) and the builder adds a head with the preset's
   `backbox*` dimensions. See "Backbox display mount".
8. Ship both LODs under the paths above; replace placeholders without code changes.

## Backbox display mount

`CabinetBuilder.getDisplayMount()` is the node the display is parented to (`display.createBackbox(mount)`).
It is placed against the head's front face on every load, glTF or procedural (`cabinet-head-mount.ts`), and
outlives the cabinet meshes, so a preset switch moves the screen instead of disposing it.
`cabinet-head.ts` (its own chunk) builds the screen's bezel, the neck between the side panels and the head,
and the head itself when the shell has none. The gameplay camera looks down at the table and never sees the
head; the menu uses `CameraController.setMachineView(true)`, which frames the whole machine.

## Runtime API

- Loader: `src/cabinet/cabinet-gltf-loader.ts` (`loadCabinetGltf`, `pickCabinetGltfUrl`, `loadOptionalInsert`).
- Orchestrator: `CabinetBuilder.loadCabinetPreset()` (async) tries glTF then procedural.
- Dependency: `@babylonjs/loaders` (side-effect import registers the glTF plugin).

## Inserts (playfield toys)

`src/cabinet/insert-gltf-loader.ts` loads visual-only insert meshes with the same
LOD rules as cabinet shells (`LOW` → `simple.glb`; `MEDIUM`/`HIGH` → `high.glb`
with simple fallback).

**Pilot wiring:** `PrismCoreFeeder`, `MagSpinFeeder`, and `NanoLoomFeeder` each call
`loadInsertGltf(tier)` to overlay `public/models/inserts/<toy-id>/{simple,high}.glb`
and hide procedural meshes when load succeeds. Colliders remain code-authored / WASM
descriptors in the feeder `createPhysics()` methods — never derive gameplay colliders
from insert art.

| Node name (substring) | Toy | Purpose |
|-----------------------|-----|---------|
| `prismCoreInner` | Prism Core | Inner chamber mesh |
| `prismCoreOuter` | Prism Core | Outer shell |
| `prismCoreShardDetail` | Prism Core | HIGH-only shard accent |
| `magSpinWell` | Mag-Spin | Well body |
| `magSpinFloor` | Mag-Spin | Well floor |
| `magSpinRingDetail` | Mag-Spin | HIGH-only ring accent |
| `nanoLoomFrame` | Nano-Loom | Frame board |
| `nanoLoomIntake` | Nano-Loom | Intake |
| `nanoLoomPinDetail` | Nano-Loom | HIGH-only pin plate |

Export checklist matches cabinet shells (Y-up, −Z forward, 1 unit = 1 game unit).
Place assets under `public/models/inserts/<toy-id>/`.
