# WASM Flag Microbench Results

Command: `npm run bench:wasm-flags` (50 spheres, warmup=30, timed=300 steps).
Each row is one run on a shared Linux build host, so treat sub-0.05 ms
differences as noise; compare rows within a table, not across tables.

## 2026-12-29 — emsdk 7.0.5 (`.emsdk-version` pin, #666)

Both SDKs built from the same sources on one host and timed alternately
(`BENCH_STEPS=3000`). No step-time change; only sizes moved.

50 spheres, the median run of 5 by mean:

| Combo | 6.0.10 mean / p50 ms | 7.0.5 mean / p50 ms | 6.0.10 .wasm KiB | 7.0.5 .wasm KiB |
|-------|----------------------|---------------------|------------------|-----------------|
| A Baseline | 0.0490 / 0.0340 | 0.0545 / 0.0330 | 203.0 | 203.3 |
| B +SIMD | 0.0539 / 0.0327 | 0.0544 / 0.0350 | 203.8 | 204.6 |
| C +SIMD+LTO | 0.0439 / 0.0284 | 0.0495 / 0.0283 | 242.1 | 237.9 |

`BENCH_SCENARIO=table`, median p50 of 8 runs: A 0.160 → 0.162 ms, B 0.161 →
0.161 ms, C 0.155 → 0.155 ms. Single runs of either SDK reach 0.21 ms, so
repeat before reading anything into one.

Shipped Release pair (combo C, `ENVIRONMENT=web,worker`):

| File | 6.0.10 bytes (gzip) | 7.0.5 bytes (gzip) |
|------|---------------------|--------------------|
| `PhysicsModule.wasm` | 247,902 (84,337) | 243,639 (83,110) |
| `PhysicsModule.js` | 20,948 (8,600) | 32,129 (10,896) |

The glue grew because Embind now ships its invokers as generated code instead
of building them with `new Function` at runtime (Emscripten 7.0.1).

## 2026-10-09 — emsdk 6.0.10 (`.emsdk-version` pin, #442 slice E)

Same sources as the pre-pin build (golden traces and parity fixture
unchanged), now with `-ffp-contract=off`, `-lembind` and the shared
`-Werror` policy.

| Combo | Flags | mean ms | p50 ms | p95 ms | .wasm KiB |
|-------|-------|---------|--------|--------|-----------|
| A Baseline | Release + always-on size/env | 0.2906 | 0.2680 | 0.3671 | 147.5 |
| B +SIMD | A + -msimd128 | 0.2754 | 0.2654 | 0.3707 | 146.9 |
| C +SIMD+LTO | B + -flto | 0.2449 | 0.2157 | 0.3005 | 164.8 |

SIMD ≈ baseline is expected: `BodyStore` is SoA but its loops still go
through `view(i).integrate()` one body at a time, so `-msimd128` has nothing
to vectorise across bodies yet (#442 slice C). Combo C stays the production
path.

## 2026-08-14 — native toolchain repair (emsdk unpinned)

| Combo | Flags | mean ms | p50 ms | p95 ms | .wasm KiB |
|-------|-------|---------|--------|--------|-----------|
| A Baseline | Release + always-on size/env | 0.8178 | 0.2211 | 1.7659 | 57.2 |
| B +SIMD | A + -msimd128 | 0.2557 | 0.2378 | 0.4040 | 57.9 |
| C +SIMD+LTO | B + -flto | 0.3160 | 0.1876 | 0.4975 | 59.1 |

## Decisions applied

- **Release `-O3`** (was `-O2`)
- **`-sMALLOC=emmalloc`** — smaller allocator footprint
- **`--closure=1`** — JS glue minification (parity-validated)
- **`EXPORTED_RUNTIME_METHODS=["HEAPF32","HEAPU32"]`** only — dropped unused addFunction/string helpers
- **SIMD + LTO ON by default** in `build-wasm.sh` (combo C production path)
- **`INITIAL_MEMORY=16777216`** (16 MB, with `ALLOW_MEMORY_GROWTH=1`)
- **emsdk pinned** in `.emsdk-version` (2026-10-09: 6.0.10; 2026-12-29: 7.0.5)

The production `.wasm` has grown with the engine since the 2026-08-14 pass
(statics, pin fields, snapshots): 168,782 bytes on 2026-10-09.
