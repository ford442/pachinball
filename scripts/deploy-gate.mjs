#!/usr/bin/env node
// The deploy gate (.github/workflows/deploy.yml): a commit ships only if every gated workflow ran on
// exactly that SHA, in full, and succeeded. Anything else blocks: a failed, cancelled or unfinished
// run, no run at all, or no answer from the API.
//
//   GITHUB_REPOSITORY=owner/name SHA=<commit> GH_TOKEN=<token> node scripts/deploy-gate.mjs

const GATED_WORKFLOWS = ['ci.yml', 'native-physics.yml']

// A pull_request run proves nothing here: native-physics.yml skips its jobs there when no path it
// covers changed. Push (to main) and manual runs always run every job.
const FULL_RUN_EVENTS = new Set(['push', 'workflow_dispatch'])

/** The newest full run decides. A green pull_request run, or an older green run, does not. */
function judge(runs) {
  const newest = runs
    .filter((run) => FULL_RUN_EVENTS.has(run.event))
    .sort((a, b) => b.run_number - a.run_number)[0]
  if (!newest) return { ok: false, state: 'none' }
  if (newest.status !== 'completed') return { ok: false, state: newest.status }
  return { ok: newest.conclusion === 'success', state: newest.conclusion }
}

const { GITHUB_REPOSITORY: repo, SHA: sha, GH_TOKEN: token, GITHUB_API_URL: api = 'https://api.github.com' } = process.env
if (!repo || !sha) {
  console.log('::error::deploy-gate needs GITHUB_REPOSITORY and SHA')
  process.exit(2)
}

let blocked = false
for (const workflow of GATED_WORKFLOWS) {
  const url = `${api}/repos/${repo}/actions/workflows/${workflow}/runs?head_sha=${sha}&per_page=100`
  const headers = { accept: 'application/vnd.github+json', ...(token && { authorization: `Bearer ${token}` }) }
  let verdict
  try {
    const response = await fetch(url, { headers })
    if (!response.ok) throw new Error(`the GitHub API answered ${response.status}`)
    verdict = judge((await response.json()).workflow_runs)
  } catch (err) {
    verdict = { ok: false, state: `unknown (${err.message})` }
  }
  console.log(`${workflow}: ${verdict.state}`)
  if (!verdict.ok) {
    console.log(`::error::${workflow} is '${verdict.state}' on ${sha}; deploy only a green commit`)
    blocked = true
  }
}
process.exitCode = blocked ? 1 : 0
