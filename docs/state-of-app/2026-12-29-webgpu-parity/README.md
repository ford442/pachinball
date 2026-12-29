# WebGPU post-process parity (2026-12-29)

| File | Shows |
| --- | --- |
| `backends.jpg` | Table, fever and jackpot: WebGL2 and WebGPU, before and after |
| `high.jpg` | The HIGH nodes (SSAO / SSR / motion blur) on WebGPU next to WebGL2 |
| `tonemap.jpg` | `?tonemap=off` (default), `aces`, `neutral` |
| `low-switch.jpg` | A runtime MEDIUM → LOW switch on WebGPU, old code and new |

How they were taken, and what that means for reading them:

- **Chromium + SwiftShader** (software WebGPU, 12 uniform buffers per stage). No real GPU was used.
- The HIGH nodes are off on software adapters; they were forced on for `high.jpg`.
- The capture script clamped `cabinetLighting.update`'s `dt` to 1/30 s. Unclamped, its colour and intensity lerps
  diverge when a frame takes longer than about 0.7 s, which software WebGPU does, and the table washes out. That is
  older than this change and is not fixed by it.
- The black diagonal bar in the WebGL2 jackpot frames is there before and after.
