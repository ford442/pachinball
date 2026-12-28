# Backbox Video Implementation Guide

## Overview

The backbox display now supports looped video playback using BabylonJS VideoTexture, with automatic fallback to static images or procedural reels.

## Architecture

### Media Priority Stack
```
1. VIDEO (if configured + loads + autoplays)
   └─ Falls back to image if it fails
   
2. STATIC IMAGE (if configured + loads)
   └─ Falls back to reels if fails
   
3. REELS/SLOTS (procedural fallback)
   └─ Shown whenever every configured source above has failed, or none is configured
```

### Layer Stack (back to front)
```
LAYER 0: Reels/Slots (deepest)
LAYER 1: Video (if playing)
LAYER 2: Image (if video disabled/failed)
LAYER 3: Animated Grid Shader
LAYER 4: UI Overlay + Scanlines (closest)
```

## Implementation Details

### Video Element Configuration
The HTML5 video element is configured with these attributes for maximum autoplay compatibility:
```javascript
video.loop = true        // Loop continuously
video.muted = true       // Required for autoplay
video.playsInline = true // Required for mobile
video.crossOrigin = 'anonymous'  // For texture access
video.preload = 'auto'   // Start loading immediately
```

### Autoplay Handling
Browsers have strict autoplay policies. The implementation handles this gracefully:

1. **Success Path**: Video loads → autoplay succeeds → hides the poster
2. **Blocked Path**: Video loads → autoplay rejected → logs a warning; the poster stays up. A blocked clip is not counted as failed
3. **Error Path**: Video fails to load → disposes video → falls back to image, then to the reels if the image failed too

### Aspect Ratio Handling
- VideoTexture automatically maintains the video's aspect ratio
- Display plane is 20x12 units (16:9), mounted on the cabinet head and moved with it on a preset switch (`docs/CABINET_GLTF.md`, "Backbox display mount")
- Letterboxing occurs automatically if video aspect differs
- Use 16:9 source video for best results

## Configuration

### config.ts (path resolution)

`resolveBackboxAssetPath(name, ext, pack?)` picks the URL:

1. `VITE_ASSET_URL` override (if set) → `{VITE_ASSET_URL}/pachinball/backbox/{pack?/}{name}.{ext}`
2. Otherwise → the build's own origin: `{BASE_URL}backbox/{pack?/}{name}.{ext}` (`public/backbox/` is copied into `dist/backbox/`, so dev, preview, staging and production all serve it themselves; the storage-host copy was a 404 for every file, #577)

Flat getters (`attract`, `fever`, `jackpot`, `reach`, `adventure`) stay on the main video/image layers. The **Nexus character pack** uses the optional `pack` folder:

```
public/backbox/nexus/{idle,reach,fever,jackpot}.png
```

Wired as `StateMediaConfig.characterLayer` (see `GameConfig.backbox.*CharacterPath`). Video takes may use `.webm` or `.mp4` on the same stem; posters are PNG. The take draws on its own plane (`display-character.ts`, between the main video / image and the LCD), so the attract video and image keep their `videoPath` / `imagePath`. If `characterLayer` is empty or fails to load, the LCD overlay emoji walk-by remains the Canvas2D fallback; it is suppressed only once a take has loaded. Photosensitive mode holds the REACH / JACKPOT pulse steady, and reduced motion skips the slide-in walk-on and holds a video take on its first frame. Do not add a third video framework — `HTMLVideoElement` (as in `display-video.ts`) is the stack.

```typescript
backbox: {
  get attractVideoPath(): string { return resolveBackboxAssetPath('attract', 'mp4') },
  get feverVideoPath(): string { return resolveBackboxAssetPath('fever', 'mp4') },
  get jackpotVideoPath(): string { return resolveBackboxAssetPath('jackpot', 'mp4') },
  get reachVideoPath(): string { return resolveBackboxAssetPath('reach', 'mp4') },
  videoReplacesReels: true,
  get attractImagePath(): string { return resolveBackboxAssetPath('attract', 'png') },
  // … matching *ImagePath getters for fever/jackpot/reach/adventure
  imageOpacity: 0.85,
  imageBlendMode: 'normal',
}
```

## File Placement

```
public/
└── backbox/
    ├── attract.mp4 / attract.png
    ├── fever.mp4 / fever.png
    ├── jackpot.mp4 / jackpot.png
    ├── reach.mp4 / reach.png
    ├── nexus/{idle,reach,fever,jackpot}.png
    └── README.md
```

## Capture / encoding (placeholder generation)

For dev placeholders or quick iteration, solid-color loops are enough:

```bash
# 640×360 H.264, 2 s loop, 30 fps — adjust hex per state
ffmpeg -f lavfi -i color=c=0xFF2244:s=640x360:d=2:r=30 -pix_fmt yuv420p public/backbox/jackpot.mp4
ffmpeg -f lavfi -i color=c=0xFF8800:s=640x360:d=2:r=30 -pix_fmt yuv420p public/backbox/fever.mp4
ffmpeg -f lavfi -i color=c=0x00CCFF:s=640x360:d=2:r=30 -pix_fmt yuv420p public/backbox/reach.mp4

# Still fallback from first frame
ffmpeg -y -i public/backbox/jackpot.mp4 -update 1 -frames:v 1 public/backbox/jackpot.png
```

Production clips: **16:9**, H.264 baseline or main, **720p–1080p**, ≤50 MB, seamless loop,
no audio track (muted autoplay). Match filenames above so config getters resolve without edits.

## Track, incident and state clips (#486 A1)

Sources live in `assets-src/backbox/` (`tracks/`, `incidents/`, `states/`), **not** in `public/`:
`vite build` copies `public/` verbatim and `deploy.py` uploads every file. `scripts/check-public-assets.mjs`
(`npm run check:public-assets`, the first CI step) fails on any `public/` file over 8 MiB or any `public/backbox/**.mp4`
that is neither a shipped manifest output nor one of `attract` / `reach` / `fever` / `jackpot`.
`assets-src/backbox/manifest.json` maps slug → source → output; `node scripts/transcode-backbox.mjs [slug…]`
(needs ffmpeg) writes the shippable H.264 High 720p clips (no audio, `+faststart`, `-maxrate 1.4M`) and a poster each. Commit the outputs.

Manifest entry fields beyond `slug` / `kind` / `source` / `output` / `poster`:

| Field | Meaning |
|---|---|
| `shipped: false` | Keep the source and the entry, ship nothing: the output must not be in `public/`. The three `incidents/` clips are marked so (nothing in `src/` or `public/machines/` references them). |
| `loop: { crossfadeSec }` | Seamless loop: the last `crossfadeSec` of the output dissolves into the first `crossfadeSec` of the source, so the last frame leads into frame 0. Output is `crossfadeSec` shorter than the source. Without it the clip hard-cuts at the loop point. |
| `fps` | Output frame rate (default 30). Use the source's 24 to avoid judder. |
| `posterTime` | Second of the source to take the poster from (default 0.5). |
| `posterWidth`, `posterColors` | `.png` posters only (default 640 / 64). A `.png` output is a real 8-bit palette PNG, because the machine JSON and `GameConfig` name `attract.png` etc. A `.webp` output stays WebP. |

### The four state loops

`public/backbox/{attract,reach,fever,jackpot}.mp4` (+ `.png` posters), the files `GameConfig.backbox.*VideoPath` /
`*ImagePath` and the machine descriptors name. Sources in `assets-src/backbox/states/` (kept under the random names
the clips arrived with; the other eight there are unused raw clips):

| State | Source | Why |
|---|---|---|
| attract | `MOpBL` | neon pachinko hall fly-through |
| reach | `ez9jU` | red glass reels with blue energy, building |
| fever | `9NBPo` | gold and silver balls spiralling out of a nebula |
| jackpot | `afhBj` | gold light burst |

To swap one, change `source` (and `posterTime`) on that entry and rerun the script for that slug.

**Clip and poster at runtime.** A state's `.png` is the clip's poster (`applyStateMedia`, `display-state-presentation.ts`): visible while
the clip loads and if it fails (404, decode error, 5 s timeout), hidden while it plays, because the image plane sits in front of the video plane.
The boot state (IDLE / attract) loads its media when the backbox is built. A failed clip frees only the clip; the next state still loads its own.

**When both fail.** The reels come back once every source the state configures has *failed* (`reelsVisibleFor`), including in states with
`showReels: false` (IDLE, JACKPOT, PORTAL_OPEN, ESCAPE): the same rule as a state with no media. While either source is still loading the
reels keep their configured value, so they do not flash on state entry. Babylon paints a failed texture as a red / black checkerboard, so
`DisplayImageLayer` hides its mesh until the next image loads. If a source recovers on a later state entry, the reels hide again.
`tests/display-video-layer.test.ts` and `tests/backbox-media-fallback.spec.ts` pin this.

**Size.** Each loop is ~0.95 MiB (121 frames, 480 px / 48-colour poster ~45 KiB). The service worker precaches every `.png`,
so posters count against `precacheTotalKiBMax`; the `.mp4` and `.webp` are not precached (`globIgnores` in `vite.config.ts`).
`npm run check:bundle` fails when `dist/` exceeds `distTotalMiBMax` (40) or any file exceeds `distFileMiBMax` (8) — see `bundle-budget.json`.

## Runtime API

```typescript
// Playback control
displaySystem.playVideo()      // Resume playback
displaySystem.pauseVideo()     // Pause playback

// Visual control
displaySystem.setVideoOpacity(0.5)     // 0.0 - 1.0
displaySystem.setVideoVisible(false)   // Show/hide

// Image controls (fallback)
displaySystem.setImageVisible(true)
displaySystem.setImageOpacity(0.85)
```

## Browser Compatibility

### Supported Formats
- **MP4 (H.264)**: Universal support - RECOMMENDED
- **WebM (VP9)**: Good support, smaller files
- **AV1**: Emerging, not recommended yet

### Autoplay Policies
| Browser | Muted Autoplay | Notes |
|---------|---------------|-------|
| Chrome | ✅ Allowed | May block based on engagement |
| Firefox | ✅ Allowed | Generally permissive |
| Safari | ✅ Allowed | iOS requires playsinline |
| Edge | ✅ Allowed | Same as Chrome |

### Fallback Behavior
A state's clip and image are requested together. If the clip fails (404, decode error, 5 s load timeout), the system:
1. Logs a warning to the console
2. Disposes the video resources
3. Keeps the static image up (if configured)
4. Shows the reels if the image has failed as well

If only autoplay is blocked, it logs a warning and leaves the image up.

## Performance Considerations

### Memory
- Video texture: ~8MB for 1080p
- Video element: Browser managed
- Total: Typically under 50MB

### CPU/GPU
- Video decoding: Hardware accelerated (GPU)
- Texture upload: Automatic, optimized
- Impact: Minimal on modern devices

### Recommendations
- Use 720p for lower-end devices
- Keep file size under 50MB
- Encode with H.264 baseline profile
- Avoid 4K (overkill for backbox display)

## Troubleshooting

### Video Not Playing
Check console for:
- `Video autoplay blocked` - Browser policy, using fallback
- `Video failed to load` - Check file path/format
- `Video load timeout` - File too large or network issue

### Video Looks Wrong
| Issue | Solution |
|-------|----------|
| Stretched | Ensure video is 16:9 aspect ratio |
| Pixelated | Increase resolution (1080p recommended) |
| Choppy | Reduce bitrate or resolution |
| No color | Check video encoding (H.264 baseline) |

### Fallback Issues
If video fails but fallback doesn't appear:
1. Check `attractImagePath` is set in config
2. Verify image file exists at path
3. Check browser Network tab for 404 errors

## Scanline/CRT Effects

The existing scanline post-process continues to work over video:
- Applied as post-process on head camera
- Affects all layers including video
- Maintains retro CRT aesthetic

To disable scanlines on video (not recommended):
- Would require separate render pipeline
- Current implementation keeps consistent look

## Examples

### Basic Video Setup
```typescript
// config.ts
backbox: {
  attractVideoPath: '/backbox/loop.mp4',
  videoReplacesReels: true,
  attractImagePath: '/backbox/fallback.png',
}
```

### Video with Reels Visible Behind
```typescript
// config.ts
backbox: {
  attractVideoPath: '/backbox/overlay.mp4',
  videoReplacesReels: false,  // Reels show through
  attractImagePath: '',
}
```

### Image-Only (No Video)
```typescript
// config.ts
backbox: {
  attractVideoPath: '',
  attractImagePath: '/backbox/attract.png',
  imageOpacity: 0.9,
}
```

### Procedural Only (No Media)
```typescript
// config.ts
backbox: {
  attractVideoPath: '',
  attractImagePath: '',
}
```
