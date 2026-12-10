# Production rollback

**Status: written, not yet rehearsed.** Rehearse it on staging before `v1.0.0` ships (#579).

## Who decides, and when

The repository owner decides (proposed; confirm before the release). Roll back on any of:

- the production smoke or `verify-live.mjs` fails after a deploy;
- `build-info.json` or the served `PhysicsModule.wasm` does not match the tag's archive (SHA mismatch);
- a spike of new errors in `window.pachinballErrors`, or players unable to boot or finish a run.

## What to redeploy

The previous release's archive: `<builds>/<buildId>/`, written by `npm run release:archive`. Both the
Deploy and Deploy staging runs upload it as the `release-<sha>` artifact before they upload to the site.
GitHub deletes artifacts after 90 days — attach a copy to the GitHub Release so it outlives that.

**`v1.0.0` has no previous release.** Production before it is an unstamped build with no archive. The
only archived fallback for the first release is the `v1.0.0-rc.1` build that passed staging. Before
deploying `v1.0.0`, download that staging run's artifact (`gh run download <run id> -n release-<sha>`)
and check that it holds `<buildId>/build-info.json`.

## Steps

Staging: add `DEPLOY_PROJECT_NAME=pachinball-staging` to the `deploy.py` lines and use the staging URL.

```bash
# 1. Copy the archive without the verifier's extra files.
rm -rf rollback-dist
rsync -a --exclude release.json --exclude release-tapes/ <builds>/<buildId>/ rollback-dist/

# 2. Check the plan, then upload. DEPLOY_TOKEN comes from the environment or .env.deploy.
DEPLOY_BUILD_DIR=rollback-dist python deploy.py --list-only
DEPLOY_BUILD_DIR=rollback-dist python deploy.py --force-all   # every file; allow ~25 minutes

# 3. The live site must serve that build: stamp, WASM bytes, headers, boot assets.
node scripts/verify-live.mjs --dist rollback-dist --url <live URL>
```

There is no remote prune. Stale hashed files from the bad build stay on the server and are harmless.

## Service worker

Redeploying restores the old `sw.js`, which differs from the bad build's, so browsers install it on their
next update check. It **cannot be forced** on an open client: the app registers with
`registerType: 'prompt'`, so the new worker waits until the player accepts the update toast, or until every
tab of the game is closed. Cabinets need the toast accepted or a browser restart.

Confirm on one machine: reload, accept the toast, and check that `build-info.json` and the running build agree.

## Replay verification

Keep both builds under `$VERIFIER_BUILDS`. The verifier replays each tape on the build whose WASM it was
played on, so scores submitted during the bad release still verify. Do not remove its archive.

## Afterwards

Record what triggered it, the two build ids and the time on the release issue, and fix forward with a new tag.
