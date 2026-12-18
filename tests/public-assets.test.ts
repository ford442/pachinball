import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  findPublicAssetViolations,
  MAX_PUBLIC_FILE_MIB,
  shippedManifestOutputs,
  STATE_LOOPS,
} from '../scripts/lib/public-assets.mjs'

const MIB = 1024 * 1024
const manifest = {
  entries: [
    { slug: 'a', output: 'tracks/a.mp4' },
    { slug: 'b', output: 'incidents/b.mp4', shipped: false },
  ],
}
const file = (p: string, size = 1000) => ({ path: p, size })

describe('public/ asset guard', () => {
  it('the size cap equals the dist per-file budget', () => {
    const budget = JSON.parse(readFileSync(path.resolve(__dirname, '..', 'bundle-budget.json'), 'utf8')) as {
      dist: { distFileMiBMax: number }
    }
    expect(MAX_PUBLIC_FILE_MIB).toBe(budget.dist.distFileMiBMax)
  })

  it('accepts manifest outputs, the four state loops, posters and small files', () => {
    const files = [
      file('public/backbox/tracks/a.mp4'),
      ...STATE_LOOPS.map((n) => file(`public/backbox/${n}.mp4`)),
      file('public/backbox/attract.png'),
      file('public/backbox/nexus/idle.png'),
      file('public/reel.png', 1.6 * MIB),
      file('public/wasm/PhysicsModule.wasm', MAX_PUBLIC_FILE_MIB * MIB),
    ]
    expect(findPublicAssetViolations({ files, manifest })).toEqual([])
  })

  it('rejects a file over the cap, names it and points at assets-src/backbox/', () => {
    const [v, ...rest] = findPublicAssetViolations({
      files: [file('public/audio/long.wav', MAX_PUBLIC_FILE_MIB * MIB + 1)],
      manifest,
    })
    expect(rest).toEqual([])
    expect(v?.file).toBe('public/audio/long.wav')
    expect(v?.message).toContain('public/audio/long.wav')
    expect(v?.message).toContain('assets-src/backbox/')
  })

  it('rejects a raw mp4 in public/backbox that is not in the manifest', () => {
    const [v, ...rest] = findPublicAssetViolations({ files: [file('public/backbox/7WQuH.mp4')], manifest })
    expect(rest).toEqual([])
    expect(v?.file).toBe('public/backbox/7WQuH.mp4')
    expect(v?.message).toContain('public/backbox/7WQuH.mp4')
    expect(v?.message).toContain('assets-src/backbox/')
  })

  it('reports an oversized stray clip once per rule, both naming the file', () => {
    const v = findPublicAssetViolations({ files: [file('public/backbox/yHb3E.mp4', 17 * MIB)], manifest })
    expect(v).toHaveLength(2)
    expect(v.every((x) => x.message.includes('public/backbox/yHb3E.mp4'))).toBe(true)
  })

  it('treats a "shipped": false entry as not shipped', () => {
    expect(shippedManifestOutputs(manifest)).toEqual(new Set(['tracks/a.mp4']))
    const v = findPublicAssetViolations({ files: [file('public/backbox/incidents/b.mp4')], manifest })
    expect(v).toHaveLength(1)
  })

  it('matches the extension case-insensitively, in any depth, and normalises backslashes', () => {
    const v = findPublicAssetViolations({
      files: [file('public/backbox/deep/er/clip.MP4'), file('public\\backbox\\tracks\\other.mp4')],
      manifest,
    })
    expect(v.map((x) => x.file)).toEqual(['public/backbox/deep/er/clip.MP4', 'public/backbox/tracks/other.mp4'])
  })

  it('does not police mp4 outside public/backbox', () => {
    expect(findPublicAssetViolations({ files: [file('public/other/demo.mp4')], manifest })).toEqual([])
  })

  it('passes on the real tree manifest', () => {
    const real = JSON.parse(
      readFileSync(path.resolve(__dirname, '..', 'assets-src', 'backbox', 'manifest.json'), 'utf8'),
    ) as { entries: Array<{ output: string; shipped?: boolean }> }
    const files = real.entries.filter((e) => e.shipped !== false).map((e) => file(`public/backbox/${e.output}`))
    expect(findPublicAssetViolations({ files, manifest: real })).toEqual([])
  })

  describe('assets-src/backbox/manifest.json against the tree', () => {
    const root = path.resolve(__dirname, '..')
    const real = JSON.parse(readFileSync(path.join(root, 'assets-src', 'backbox', 'manifest.json'), 'utf8')) as {
      entries: Array<{ slug: string; kind: string; source: string; output: string; poster: string; shipped?: boolean; loop?: { crossfadeSec: number } }>
    }
    const entries = real.entries.map((e) => [e.slug, e] as const)

    it.each(entries)('%s: the source exists', (_slug, e) => {
      expect(existsSync(path.join(root, 'assets-src', 'backbox', e.source))).toBe(true)
    })

    it.each(entries)('%s: output and poster are in public/backbox exactly when shipped', (_slug, e) => {
      const shipped = e.shipped !== false
      expect(existsSync(path.join(root, 'public', 'backbox', e.output))).toBe(shipped)
      expect(existsSync(path.join(root, 'public', 'backbox', e.poster))).toBe(shipped)
    })

    it('the four state loops are manifest entries with the names GameConfig and the machine JSON use', () => {
      const states = real.entries.filter((e) => e.kind === 'state')
      expect(states.map((e) => e.slug).sort()).toEqual([...STATE_LOOPS].sort())
      for (const e of states) {
        expect(e.output).toBe(`${e.slug}.mp4`)
        expect(e.poster).toBe(`${e.slug}.png`)
        expect(e.loop?.crossfadeSec).toBeGreaterThan(0)
        expect(e.shipped).not.toBe(false)
      }
    })

    it('a .png poster is a real PNG (not WebP bytes under a .png name)', () => {
      for (const e of real.entries.filter((x) => x.poster.endsWith('.png') && x.shipped !== false)) {
        const head = readFileSync(path.join(root, 'public', 'backbox', e.poster)).subarray(0, 8)
        expect([...head]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
      }
    })
  })
})
