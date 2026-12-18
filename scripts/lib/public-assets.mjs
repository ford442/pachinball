/**
 * Rules for what may sit in public/ (the recurrence guard for the 2026-12 incident, where twelve raw MP4s
 * (107 MiB) were committed to public/backbox/ and Vite copied them into dist/ verbatim). Pure functions: the
 * CLI (scripts/check-public-assets.mjs) walks the disk, tests/public-assets.test.ts feeds them lists.
 *
 *   1. No file under public/ is larger than MAX_PUBLIC_FILE_MIB. This mirrors `dist.distFileMiBMax` in
 *      bundle-budget.json (tests/public-assets.test.ts keeps the two equal); it is checked on the source tree so a
 *      raw clip fails in seconds in the first CI job instead of after a build.
 *   2. An .mp4 under public/backbox/ must be a transcoded output listed in assets-src/backbox/manifest.json
 *      (an entry with `"shipped": false` is NOT an output) or one of the four state loops.
 */

export const MAX_PUBLIC_FILE_MIB = 8

/** The four display-state loops served as public/backbox/<name>.mp4 (attract.png etc. are their posters). */
export const STATE_LOOPS = ['attract', 'reach', 'fever', 'jackpot']

const SOURCES_HINT = 'Put source media in assets-src/backbox/ and ship only the transcoded output (node scripts/transcode-backbox.mjs).'

/** Normalise to forward slashes, no leading `./`. */
function norm(p) {
  return p.replace(/\\/g, '/').replace(/^\.\//, '')
}

/**
 * Manifest outputs that ship, as paths relative to public/backbox/. Entries marked `"shipped": false` are
 * sources kept for later and must not be in public/.
 * @param {{ entries?: Array<{ output?: string, shipped?: boolean }> }} manifest
 * @returns {Set<string>}
 */
export function shippedManifestOutputs(manifest) {
  const out = new Set()
  for (const entry of manifest.entries ?? []) {
    if (typeof entry.output === 'string' && entry.shipped !== false) out.add(norm(entry.output))
  }
  return out
}

/**
 * @param {{ files: Array<{ path: string, size: number }>, manifest: { entries?: Array<{ output?: string, shipped?: boolean }> } }} input
 *   `path` is relative to the repo root with a `public/` prefix, e.g. `public/backbox/attract.mp4`.
 * @returns {Array<{ file: string, message: string }>}
 */
export function findPublicAssetViolations({ files, manifest }) {
  const violations = []
  const allowedClips = shippedManifestOutputs(manifest)
  for (const name of STATE_LOOPS) allowedClips.add(`${name}.mp4`)
  const maxBytes = MAX_PUBLIC_FILE_MIB * 1024 * 1024

  for (const { path, size } of files) {
    const file = norm(path)
    if (size > maxBytes) {
      violations.push({
        file,
        message: `${file} is ${(size / 1024 / 1024).toFixed(1)} MiB; nothing in public/ may exceed ${MAX_PUBLIC_FILE_MIB} MiB (it is copied into dist/ as is). ${SOURCES_HINT}`,
      })
    }
    const rel = file.startsWith('public/backbox/') ? file.slice('public/backbox/'.length) : null
    if (rel !== null && rel.toLowerCase().endsWith('.mp4') && !allowedClips.has(rel)) {
      violations.push({
        file,
        message: `${file} is not a shipped backbox clip: it is neither an output in assets-src/backbox/manifest.json (shipped, not "shipped": false) nor a state loop (${STATE_LOOPS.join(', ')}). ${SOURCES_HINT}`,
      })
    }
  }
  return violations
}
