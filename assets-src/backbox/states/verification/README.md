# State-loop browser check (2026-12-18)

Read-backs of the backbox composite texture (`backboxComposite`) in headless Chromium 158 (SwiftShader, no emcc, so the
Rapier fallback), from `vite preview` of a production build, one image per display state. Not shipped; kept as evidence.

| File | What it shows |
|---|---|
| `playing-<state>.jpg` | The state's clip playing (`<video>` `paused: false`, `currentTime` advancing, 1310x720, loops). `displayImage` hidden so the clip is not veiled (see below). |
| `poster-<state>.jpg` | The `.mp4` request aborted: `DisplayVideo` logs one `Failed to load`, and the `.png` poster is the picture. |

States: `attract` = IDLE, `reach`, `fever`, `jackpot` (a real `game.triggerJackpot()`; a bare `display:set jackpot` is reverted on the next sim tick).

**These were made on a scratch build with a patch to `src/display/display-video.ts` and `display-image.ts`.** Without it, on `main` today:
(1) a replaced clip's late empty-`src` `error` event runs its `onerror` and disposes the NEW clip, and its 5 s load-timeout can do the same;
(2) `VideoTexture({ autoPlay: false })` plays muted and pauses on the first `playing` event, racing the layer's own `play()`, so the first clip freezes at ~0.5 s;
(3) `DisplayImageLayer` leaves `emissiveColor` black unless the blend mode is `additive`, so on an unlit material the poster renders black (never visible) and,
at the default 0.87 opacity, veils the clip. The pull request carries the patch.
