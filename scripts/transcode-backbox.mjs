#!/usr/bin/env node
/**
 * #486 A1 — transcode the backbox video sources in assets-src/backbox/ into the
 * shippable clips under public/backbox/ (H.264 High 720p30, no audio, faststart,
 * ≤ ~2.5 MB) plus one .webp poster per clip. maxrate is 1.4M, not 1.8M: the 15 clips must fit the
 * 40 MiB dist cap (bundle-budget.json) next to ~12 MiB of app. Driven by assets-src/backbox/manifest.json;
 * the outputs are committed, so this only reruns when a source changes.
 *
 * Manifest entry fields beyond slug / kind / source / output / poster:
 *   shipped: false  the source and entry are kept, but nothing is written to public/ (scripts/check-public-assets.mjs
 *                   rejects its output there). Naming such a slug on the command line is an error.
 *   loop: { crossfadeSec }  make the clip loop seamlessly: the last crossfadeSec of the output is a dissolve into the
 *                   first crossfadeSec of the source, so output frame N is followed by output frame 0 as if it were
 *                   the next source frame. Output length = source length - crossfadeSec. Without `loop` the clip is
 *                   transcoded as is (a hard cut at the loop point).
 *   fps             output frame rate (default 30). Use the source rate (24) to avoid 24 -> 30 judder.
 *   posterTime      second of the SOURCE to take the poster from (default 0.5).
 *   posterWidth, posterColors  .png posters only: width (default 640) and palette size (default 64). A .png poster is
 *                   a real PNG (8-bit palette) because the machine JSON and the default config name `attract.png` etc.;
 *                   the service worker precaches every .png, so keep these small (bundle-budget.json precacheTotalKiBMax).
 *
 * Usage:
 *   node scripts/transcode-backbox.mjs            # transcode every shipped entry
 *   node scripts/transcode-backbox.mjs neon-helix # only the named slugs
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const srcDir = join(root, 'assets-src', 'backbox')
const outDir = join(root, 'public', 'backbox')
const TARGET_MIB = 2.5

const manifest = JSON.parse(readFileSync(join(srcDir, 'manifest.json'), 'utf8'))
const only = new Set(process.argv.slice(2))
const entries = manifest.entries.filter((e) => only.size === 0 || only.has(e.slug))
if (only.size > 0 && entries.length !== only.size) {
  console.error(`Unknown slug(s): ${[...only].filter((s) => !entries.some((e) => e.slug === s)).join(', ')}`)
  process.exit(1)
}
const notShipped = entries.filter((e) => e.shipped === false)
if (only.size > 0 && notShipped.length > 0) {
  console.error(`Not shipped (manifest "shipped": false), refusing to write into public/: ${notShipped.map((e) => e.slug).join(', ')}`)
  process.exit(1)
}
const toBuild = entries.filter((e) => e.shipped !== false)

/** Duration in seconds, read from ffmpeg's banner (`Duration: HH:MM:SS.ff`); ffmpeg is the only binary this script needs. */
function sourceDuration(input) {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-i', input], { encoding: 'utf8' })
  if (r.error) throw new Error(`ffmpeg not runnable: ${r.error.message}`)
  const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(r.stderr)
  if (!m) throw new Error(`cannot read the duration of ${input}`)
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])
}

function ffmpeg(args) {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: 'inherit' })
  if (r.error) throw new Error(`ffmpeg not runnable: ${r.error.message}`)
  if (r.status !== 0) throw new Error(`ffmpeg exited ${r.status}`)
}

let oversize = 0
for (const entry of toBuild) {
  const input = join(srcDir, entry.source)
  const video = join(outDir, entry.output)
  const poster = join(outDir, entry.poster)
  mkdirSync(dirname(video), { recursive: true })
  mkdirSync(dirname(poster), { recursive: true })

  const fps = entry.fps ?? 30
  const x = entry.loop?.crossfadeSec
  const encode = ['-c:v', 'libx264', '-profile:v', 'high', '-preset', 'slow', '-crf', '23', '-maxrate', '1.4M', '-bufsize', '2.8M', '-pix_fmt', 'yuv420p', '-movflags', '+faststart']
  if (x === undefined) {
    ffmpeg(['-i', input, '-map', '0:v:0', '-an', '-vf', `scale=-2:720,fps=${fps}`, ...encode, video])
  } else {
    const dur = sourceDuration(input)
    if (!(x > 0 && dur > 2 * x)) throw new Error(`${entry.slug}: crossfadeSec ${x} does not fit a ${dur.toFixed(2)} s source`)
    // body = source[x..end], head = source[0..x]; dissolve the last x seconds of the body into the head.
    const graph =
      `[0:v]scale=-2:720,fps=${fps},split=2[a][b];` +
      `[a]trim=start=${x},setpts=PTS-STARTPTS[body];[b]trim=end=${x},setpts=PTS-STARTPTS[head];` +
      `[body][head]xfade=transition=fade:duration=${x}:offset=${(dur - 2 * x).toFixed(4)}[v]`
    ffmpeg(['-i', input, '-filter_complex', graph, '-map', '[v]', '-an', ...encode, video])
  }

  const at = String(entry.posterTime ?? 0.5)
  if (poster.endsWith('.png')) {
    const w = entry.posterWidth ?? 640
    const colors = entry.posterColors ?? 64
    const vf = `scale=${w}:-2,split[a][b];[a]palettegen=max_colors=${colors}:stats_mode=single[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:new=1`
    ffmpeg(['-ss', at, '-i', input, '-map', '0:v:0', '-frames:v', '1', '-vf', vf, '-update', '1', poster])
  } else {
    ffmpeg(['-ss', at, '-i', input, '-map', '0:v:0', '-frames:v', '1', '-vf', 'scale=-2:720', '-c:v', 'libwebp', '-quality', '80', poster])
  }

  const mib = statSync(video).size / 1024 / 1024
  const flag = mib > TARGET_MIB ? '  OVER TARGET' : ''
  if (flag) oversize++
  console.log(`${entry.slug}: ${relative(root, video)} ${mib.toFixed(2)} MiB, poster ${(statSync(poster).size / 1024).toFixed(0)} KiB${flag}`)
}

if (oversize > 0) {
  console.error(`${oversize} clip(s) above the ${TARGET_MIB} MiB target`)
  process.exit(1)
}
