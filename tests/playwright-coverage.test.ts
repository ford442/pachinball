/**
 * Every Playwright spec is run by some workflow (#519 A). The nightly runs every spec the dev
 * config (playwright.config.ts) matches; the specs that config ignores because they need another
 * one (the preview bundle, the no-WASM degrade server) must be named in ci.yml, or have a config of
 * their own that a deploy workflow runs (DEPLOY_CONFIG_SPECS).
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = join(__dirname, '..')
const read = (rel: string) => readFileSync(join(root, rel), 'utf8')

const specs = readdirSync(join(root, 'tests')).filter((f) => f.endsWith('.spec.ts')).sort()

/**
 * Specs of the production build that ci.yml does not run, the config that matches each, and the
 * workflow that runs that config. deploy.yml also runs weekly on main as a dry run; deploy-staging.yml
 * only runs when someone dispatches it.
 */
const DEPLOY_CONFIG_SPECS: Record<string, { config: string; workflow: string }> = {
  'smoke-prod.spec.ts': { config: 'playwright.production.config.ts', workflow: 'deploy.yml' },
  'visual-audit.spec.ts': { config: 'playwright.visual.config.ts', workflow: 'deploy-staging.yml' },
}

/** The dev config's OTHER_CONFIG_SPECS globs (`**\/name.spec.ts` / `**\/prefix-*.spec.ts`) as regexes. */
function otherConfigPatterns(): RegExp[] {
  const config = read('playwright.config.ts')
  const block = /const OTHER_CONFIG_SPECS = \[([\s\S]*?)\]/.exec(config)?.[1]
  if (!block) throw new Error('playwright.config.ts: OTHER_CONFIG_SPECS not found')
  return [...block.matchAll(/'\*\*\/([^']+)'/g)].map((m) => {
    const glob = m[1] ?? ''
    return new RegExp(`^${glob.replace(/\./g, '\\.').replace(/\*/g, '[^/]*')}$`)
  })
}

describe('Playwright spec coverage', () => {
  it('the nightly runs the whole dev-config suite', () => {
    const nightly = read('.github/workflows/nightly.yml')
    expect(nightly).toMatch(/run: npx playwright test --shard=/)
    // No file filter, no --grep: the shard covers everything the config matches.
    expect(nightly).not.toMatch(/npx playwright test --shard=\S+ \S+\.spec\.ts/)
    // Every shard of the matrix is run: `shard: [1..N]` against `/N`.
    const shards = /shard: \[([\d, ]+)\]/.exec(nightly)![1]!.split(',').map(Number)
    const total = Number(/--shard=\$\{\{ matrix\.shard \}\}\/(\d+)/.exec(nightly)![1])
    expect(shards).toEqual(Array.from({ length: total }, (_, i) => i + 1))
    // The opt-in perf baseline skips itself in the shards; its own job switches it on.
    expect(nightly).toMatch(/PERF_BASELINE: '1'\s+run: npx playwright test tests\/perf-baseline\.spec\.ts/)
  })

  it('every spec the dev config ignores is named in ci.yml or run by a deploy workflow', () => {
    const patterns = otherConfigPatterns()
    const ci = read('.github/workflows/ci.yml')
    const ignored = specs.filter((spec) => patterns.some((re) => re.test(spec)))
    expect(ignored.length).toBeGreaterThan(0)
    const runByDeploy = (spec: string): boolean => {
      const own = DEPLOY_CONFIG_SPECS[spec]
      return own !== undefined &&
        read(own.config).includes(spec.replace('.spec.ts', '')) &&
        read(`.github/workflows/${own.workflow}`).includes(`--config=${own.config}`)
    }
    const missing = ignored.filter((spec) =>
      !ci.includes(`tests/${spec}`) &&
      !(spec === 'physics-degrade.spec.ts' && ci.includes('playwright.degrade.config.ts')) &&
      !runByDeploy(spec))
    expect(missing, `specs no workflow runs: ${missing.join(', ')}`).toEqual([])
  })

  it('the WebGPU guards are in the blocking smoke job', () => {
    const ci = read('.github/workflows/ci.yml')
    expect(ci).toContain('tests/webgpu-no-glslang.spec.ts')
    expect(ci).toContain('tests/webgpu-boot.spec.ts')
  })
})
