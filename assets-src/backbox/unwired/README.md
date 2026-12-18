# Unwired backbox clips

Twelve clips added to `public/backbox/` on 2026-12-10 (e674704). Nothing in `src/` or a machine file plays
them yet, and at full size they took `dist/` to ~145 MiB against the 40 MiB cap in `bundle-budget.json`
(six were over the 8 MiB per-file cap), so `npm run check:bundle` failed in CI and in both deploy workflows.

They wait here, outside the build, until they are wired up. To ship one: add an entry to
`../manifest.json` (source `unwired/<name>.mp4`, output under `public/backbox/`) and run
`node scripts/transcode-backbox.mjs <slug>` for the 720p ~2.5 MB clip and its poster, then point a
config or machine `VideoRef` at the output.
