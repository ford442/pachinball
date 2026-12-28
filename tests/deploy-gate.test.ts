/**
 * The deploy gate (scripts/deploy-gate.mjs), run as deploy.yml runs it, against a fake GitHub API;
 * and the two workflow properties it rests on: every push to main runs every gated job, and
 * native-physics.yml's one required check cannot read a failure as a skip.
 */
import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const root = join(__dirname, '..')
const read = (rel: string) => readFileSync(join(root, rel), 'utf8')

const SHA = 'a357805000000000000000000000000000000000'

interface Run {
  event: string
  status: string
  conclusion: string | null
  run_number: number
}

const run = (conclusion: string | null, extra: Partial<Run> = {}): Run => ({
  event: 'push',
  status: conclusion === null ? 'in_progress' : 'completed',
  conclusion,
  run_number: 1,
  ...extra,
})

let server: Server
let api: string
let runs: Record<string, Run[]> = {}
let requests: string[] = []
let apiStatus = 200

beforeAll(async () => {
  server = createServer((req, res) => {
    requests.push(req.url ?? '')
    const workflow = /\/workflows\/([^/]+)\/runs/.exec(req.url ?? '')?.[1] ?? ''
    res.writeHead(apiStatus, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ workflow_runs: runs[workflow] ?? [] }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  api = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(() => {
  server.close()
})

/** Run the gate as deploy.yml does, with both workflows' runs for the SHA. */
function gate(ci: Run[], native: Run[], status = 200): Promise<{ code: number; out: string }> {
  runs = { 'ci.yml': ci, 'native-physics.yml': native }
  requests = []
  apiStatus = status
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [join(root, 'scripts/deploy-gate.mjs')],
      { env: { ...process.env, GITHUB_REPOSITORY: 'o/r', SHA, GH_TOKEN: 't', GITHUB_API_URL: api } },
      (err, stdout) => resolve({ code: err ? Number(err.code) : 0, out: stdout }),
    )
  })
}

describe('deploy gate', () => {
  const green = [run('success')]

  it('passes a commit both workflows succeeded on, asking about exactly that SHA', async () => {
    expect((await gate(green, green)).code).toBe(0)
    expect(requests).toHaveLength(2)
    for (const url of requests) expect(url).toContain(`head_sha=${SHA}`)
  })

  it('a red Native Physics run blocks the deploy', async () => {
    const res = await gate(green, [run('failure')])
    expect(res.code).toBe(1)
    expect(res.out).toContain("::error::native-physics.yml is 'failure'")
  })

  it('a red CI run blocks the deploy', async () => {
    const res = await gate([run('failure')], green)
    expect(res.code).toBe(1)
    expect(res.out).toContain("::error::ci.yml is 'failure'")
  })

  it.each([
    ['no run at all', []],
    ['a cancelled run', [run('cancelled')]],
    ['a skipped run', [run('skipped')]],
    ['an unfinished run', [run(null)]],
    ['only a pull_request run, which may have skipped every job', [run('success', { event: 'pull_request' })]],
    ['a newer failure after an older success', [run('success'), run('failure', { run_number: 2 })]],
    ['a newer unfinished run after an older success', [run('success'), run(null, { run_number: 2 })]],
  ])('blocks on %s', async (_name, native) => {
    expect((await gate(green, native)).code).toBe(1)
  })

  it('takes the newest full run: a later manual run supersedes a failure', async () => {
    const native = [run('failure'), run('success', { event: 'workflow_dispatch', run_number: 2 })]
    expect((await gate(green, native)).code).toBe(0)
  })

  it('blocks when the API gives no answer', async () => {
    expect((await gate(green, green, 500)).code).toBe(1)
  })

  it('is what deploy.yml runs', () => {
    expect(read('.github/workflows/deploy.yml')).toContain('run: node scripts/deploy-gate.mjs')
  })
})

describe('the runs the gate reads are full runs', () => {
  /** The `on:` block of a workflow. */
  const triggers = (yml: string) => /^on:\n((?: {2}.*\n|\n)+)/m.exec(yml)?.[1] ?? ''

  it.each(['ci.yml', 'native-physics.yml'])('%s runs on every push to main, with no path filter', (file) => {
    const on = triggers(read(`.github/workflows/${file}`))
    expect(on).toContain('branches: [main]')
    expect(on).not.toContain('paths')
  })

  const native = read('.github/workflows/native-physics.yml')
  const jobs = new Map(
    native
      .slice(native.indexOf('\njobs:\n'))
      .split(/^ {2}(?=[a-z0-9_]+:$)/m)
      .slice(1)
      .map((block) => [block.slice(0, block.indexOf(':')), block] as const),
  )
  const gated = [...jobs.keys()].filter((id) => id !== 'changes' && id !== 'result')

  it('every Native Physics job hangs off `changes` and is counted by `result`', () => {
    expect(gated.length).toBeGreaterThanOrEqual(8)
    const result = jobs.get('result') ?? ''
    for (const id of gated) {
      expect(jobs.get(id), id).toContain("    needs: changes\n    if: needs.changes.outputs.native == 'true'\n")
      expect(result, `result.needs must list ${id}`).toContain(`      - ${id}\n`)
    }
    expect(result).toContain('    if: always()\n')
  })
})
