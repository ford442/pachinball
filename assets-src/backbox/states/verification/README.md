# State-loop browser check (2026-12-18)

Read-backs of the backbox composite texture (`backboxCompositeTexture`) in headless Chromium (SwiftShader, no emcc, so the
Rapier fallback), from `vite preview` of the production build, `?renderer=webgl2&machine=weeks-on-fire`. Not shipped; kept as evidence.
Taken on the build with the `src/display` fixes (no scratch patch).

| File | What it shows |
|---|---|
| `playing-boot-attract.jpg` | Straight after START GAME, before any state change: `attract.mp4` playing (the boot state used to load nothing). |
| `playing-<state>.jpg` | The state's clip playing (`<video>` `paused: false`, `currentTime` advancing, 1310x720), the poster hidden by the layer itself. |
| `poster-<state>.jpg` | `**/backbox/*.mp4` aborted: `DisplayVideo` logs one `Failed to load` per request and the `.png` poster is the picture. |

States: `attract` = IDLE (reached by reach -> idle), `reach`, `fever`, `jackpot` (a real `game.triggerJackpot()`).
The flat coloured block at the left and the state text are other layers (state tint, LCD), not part of the clip.
