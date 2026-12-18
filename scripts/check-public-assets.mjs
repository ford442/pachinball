#!/usr/bin/env node
/**
 * Fast source-tree guard (first CI job): fail on an oversized file in public/ or a stray .mp4 in
 * public/backbox/. Rules and rationale: scripts/lib/public-assets.mjs. `npm run check:public-assets`.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { findPublicAssetViolations } from './lib/public-assets.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) yield* walk(path)
    else if (entry.isFile()) yield path
  }
}

const files = [...walk(join(root, 'public'))].map((p) => ({
  path: relative(root, p).split('\\').join('/'),
  size: statSync(p).size,
}))
const manifest = JSON.parse(readFileSync(join(root, 'assets-src', 'backbox', 'manifest.json'), 'utf8'))
const violations = findPublicAssetViolations({ files, manifest })

if (violations.length > 0) {
  for (const v of violations) console.error(`::error file=${v.file}::${v.message}`)
  console.error(`[public-assets] ${violations.length} violation(s)`)
  process.exit(1)
}
console.log(`[public-assets] OK — ${files.length} files in public/, none over the cap, every backbox .mp4 is shipped`)
