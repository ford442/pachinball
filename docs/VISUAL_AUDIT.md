# Visual audit (Release 3/5, #577)

A cross-viewport, cross-state audit of the **production build** (`vite preview` of `dist/`, or a deployed URL),
not the dev server. It is `tests/visual-audit.spec.ts`, run by `playwright.visual.config.ts`:

```bash
npm run build
npm run test:visual                                           # vite preview on :4174
BASE_URL=https://host/pachinball-staging/ npm run test:visual # the deployed build
npx playwright test -c playwright.visual.config.ts --update-snapshots   # refresh the baselines
```

`deploy-staging.yml` runs it twice: against the preview bundle before the upload, and against `STAGING_URL`
after it.

## What each test pins

| Test | Pins |
|---|---|
| `viewport <name>` ×9 | 360×640, 390×844, 768×1024, 1366×768, 1920×1080, 2560×1440 and the landscape 844×390, 640×360, 1024×768. Menu and play: **no scroll in either axis** and the layout viewport is not widened (a phone zooming out), cabinet / Start / HUD / touch controls inside the screen, Start inside the cabinet, the cabinet / map / campaign pickers do not sit on the flipper buttons, the HUD does not run under them, the keyboard legend is hidden on touch, touch targets ≥ 44 px, `Best:` keeps its label. All four cabinet presets are loaded in turn: the backbox half and the playfield half of the frame are drawn, not blown out, nothing scrolls. **Zero** console errors, page errors, failed or 4xx requests. |
| `safe-area insets` | CDP `Emulation.setSafeAreaInsetsOverride` (portrait notch, landscape notch): cabinet, HUD and touch controls stay inside the inset box. |
| `quality tiers` | LOW: FXAA, no sharpen, 1× samples, no heavy passes. MEDIUM / HIGH: 4× MSAA, no FXAA; HIGH's SSAO / SSR / motion blur are planned or omitted *with a reason* (software GL and mobile omit them). Frame drawn and not blown out, no shader compile errors. |
| `backbox display` | IDLE → REACH → FEVER → JACKPOT on WebGL2 (GLSL), no console errors. The WGSL ≡ GLSL comparison needs a WebGPU adapter and is **skipped without one**. |
| `states` (390×844, 1366×768) | Loading (progress line, Start disabled), boot failure with no WebGL and no WASM (readable `role=alert` banner, "Load failed", not a white page), offline / empty leaderboard, name entry, game over, fresh profile. |
| `text and UI` | WCAG AA contrast of every visible text node against the pixels actually behind it (the canvas frame is captured with the DOM hidden, the stacked CSS backgrounds are composited over it, the worst of 24 samples counts), and a `:focus-visible` ring on every menu control reached with Tab. |

## Baselines

`tests/visual-audit.spec.ts-snapshots/` holds `toHaveScreenshot` baselines of the **layout** with the WebGL canvas
hidden (`tests/visual-audit.css`): the 3D frame is software-rendered and animated, so it is audited by pixel
statistics instead (mean luma per half, share of blown-out / black pixels). Tolerance is `threshold 0.2`,
`maxDiffPixelRatio 0.01`. They are Linux Chromium baselines; if a Playwright browser bump shifts anti-aliasing,
refresh them from the CI artifact rather than loosening the tolerance.

## Defects found and fixed

| # | Defect (production build) | Cause | Fix |
|---|---|---|---|
| 1 | The page scrolled sideways and down: `scrollWidth` 564 on a 360 px phone (the mobile layout viewport widened, the whole page rendered zoomed out), `scrollHeight` 845 on a 768 px desktop | `body::after`, the ambient glow, was a fixed `120vh` square whose box stuck out of the viewport | `inset: 0` with the same radial gradient (`src/style/base.css`); `html { overflow: hidden }` |
| 2 | Start was below the fold on a 360×640 phone (y = 686 on a 640 px screen), under two keyboard-only instruction lines | Menu ordered Best → keyboard hints → Today's machine → Start | On touch layouts the hints are hidden and Start is ordered right under Best (`mobile-responsive.css`) |
| 3 | Every boot logged a 404 and the backbox art never showed | In production the backbox media URL pointed at `storage.noahcohn.com/pachinball/backbox/…`, which answers 404 for every file; the same files are bundled in `dist/backbox` | `backboxAssetUrl` is the bundled same-origin copy; the CDN only through `VITE_ASSET_URL` (`src/config/api.ts`) |
| 4 | Uncovered by #3: playing the REACH / FEVER clip threw `updateVideoTexture is not a function` every frame (WebGL2 and WebGPU) | Babylon's video-texture engine extension was never imported (tree-shaken) | Side-effect imports in `display-video.ts` / `display-character.ts` |
| 5 | HUD "Best" showed a bare number (`0`) | `updateHUD` wrote the number over the `Best: 0` label | `Best: ${n}` (`game-ui-hud.ts`) |
| 6 | On touch screens the cabinet / map / campaign pickers lay on top of the flipper buttons; the HUD ran down the left edge under them; PAUSE sat on the NEXUS title in the menu | Mouse-only pickers shown at every size; HUD a column; PAUSE always visible | Pickers hidden on `(pointer: coarse), (max-width: 768px)` (their `display` rule came later in the cascade, so the rule is last in `selectors.css`); HUD a compact row; PAUSE hidden behind the menu |
| 7 | A 640×360 landscape phone got a 206 px cabinet; a landscape phone wider than 768 px ignored the safe-area inset; on a 1366×768 laptop the cabinet touched the keyboard legend | `--cabinet-size` subtracted the flipper-button height although the buttons are drawn inside the cabinet, only had a safe-area term under 768 px, and used 85 vh | `min(82dvh − insets, 85vw)` (94 vw ≤ 480 px); `body` is `100dvh` with safe-area padding |
| 8 | No focus ring anywhere on keyboard navigation | Buttons restyled `:hover` only | Global `:focus-visible` (3 px `#ffd400`) |
| 9 | Keyboard legend `#555` on the room gradient (≈ 2.6:1, computed) and a HUD plate that was only 50 % opaque, so its contrast depended on the scene behind it | Low-contrast colour; translucent plate | `#9aa3b2` (≈ 7.6:1); plate 78 % |
| 10 | Three fonts on one screen (serif buttons, sans text, Courier leaderboard) | `Orbitron` is referenced but never shipped (no `@font-face`); `button { font-family: 'Orbitron' }` had no fallback | One `--font-ui` stack used everywhere (inline styles included) |
| 11 | The menu sat over a black canvas with a dimmed Start and no sign of life while booting | No progress state | `#boot-progress` ("Loading cabinet…" + indeterminate bar), "Could not load" on failure |
| 12 | The leaderboard was a blank green box offline / before the first fetch, and 400 px wide on a 360 px screen | No status line; fixed width | "Loading scores…" / "Leaderboard unavailable offline…"; `min(400px, 100vw − 32px)` |
| 13 | Touch controls under 44 px (measured: the add-map link, 74×38) | Fixed paddings | `min-height/min-width: 44px` under `(pointer: coarse)` |
| 14 | `backbox/adventure.mp4` / `.png` requested on every adventure run, neither exists | The ADVENTURE state's default clip paths were never backed by files; the host answers a missing file with a redirect off-site (a failed request in the smoke) | Defaults are `''` (shader background only; a machine may still name its own); `tests/backbox-assets-shipped.test.ts` pins every default path to a shipped file |
| 15 | Four `sounds/*.mp3` fetches per boot (CORS console error in the smoke), then the synth anyway | `loadGoldBallSounds` tried files that never shipped | Registers the synthesized cues directly (`tests/gold-ball-sounds.test.ts`) |
| 16 | Deploy left the previous build live: `index.html`, `sw.js`, `build-info.json` unchanged | Hashed names of equal length keep a file's size, and both `deploy.py` and the storage manager skip a same-size file | Client always sends non-hashed small files, and the bundle POST carries `force=1` (docs/STAGING.md) |
| 17 | The staging folder URL shows a directory listing, not the game | `test.1ink.us` does not map a folder to `index.html` | Configs / scripts / workflow accept and derive the `…/index.html` entry URL |
| 18 | `deploy-staging.yml` was invalid YAML (an unquoted `: ` in a step name), failing CI's knip step on every push | Added by this audit | Step names quoted |

## Not done / follow-ups

- **WGSL ≡ GLSL parity** and the HIGH-only SSAO / SSR / motion-blur look were not rendered here: the sandbox's software
  WebGPU device is lost as soon as a canvas presents (`A valid external Instance reference no longer exists`, the same on a
  local preview), and software GL omits the heavy passes. The tests run and assert when an adapter exists
  (`WEBGPU_CI`), and skip loudly when not.
- **Orbitron** is still not shipped (a self-hosted woff2 is ~15–20 KB, and `precacheTotalKiB` is at 6718 / 6740):
  the fonts are now consistent, not the intended face. Shipping it is a budget decision.
- **Zone intro videos** (`videos/zones/*.mp4`, 28 of them) are referenced but not shipped: filed as #599.
- **Flaky delivery from the audit sandbox**: ~17 % of requests to the staging host failed (000 / 502) and a boot that loses a
  chunk stalls on "Loading cabinet…" until the 30 s watchdog banner. The staging runs went through a retrying local relay
  (see the State of the App report); CI's network does not need it.
- On touch layouts the cabinet picker is hidden (it had no usable place); the menu has no cabinet entry yet.
- Name entry and the leaderboard are built from inline styles, not CSS classes, which is why their fonts were
  missed by the stylesheet.
- `tests/mobile-touch-smoke.spec.ts` fails in a sandbox whose Chromium is not the Playwright-pinned build
  (`Browser.setWindowBounds`), with or without these changes; the touch layout is covered by the viewport tests.
