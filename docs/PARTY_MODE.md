# Party mode

Local multiplayer: 2–4 players pass one keyboard, phone or gamepad. Each plays one **complete run on a shared
seed**, so physics, rules and the tape format are the same as single player. "Same luck" means the random draws
are equal; the ball's path still depends on how each player plays.

## Files (`src/party/`)

| File | Role |
|---|---|
| `party-match.ts` | Pure match state: names, turn order, seed, table, results, ties, rematch. No Babylon, no DOM. |
| `party-menu.ts` | In the entry chunk. The menu buttons, and what `game-lifecycle.ts` asks at start and game over. `Game` builds its `PartyContext` (not a `*Host`). |
| `party-session.ts`, `party-screen.ts`, `party-styles.ts` | Lazy chunk: setup, hand-over, standings, winner, the in-turn line, the backbox call-out and light sweep. |

## The same start for every turn

A seed pins the random streams but not the physics world: two runs started one after the other in one page do
not hash the same at frame 0. The session keeps turn 1's frame-0 C++ snapshot (the recorder's fingerprint) and
`ReplaySnapshotSync.primeStart` restores it before each later turn records. `tests/party-mode.spec.ts` compares
seed, snapshot and state hash of both turns.

## What the table is

| Selected when the match starts | Each turn plays |
|---|---|
| A machine with its own playfield, or vanilla | That table, one random seed |
| Daily or free cascade | One cascade, drawn once |
| Table of the week, or a `?seed=` challenge | That seed's weekly table (a rematch keeps it: the seed is the table) |

Party mode is not offered with Campaign selected or while a replay is on screen.

## Unranked

The profile belongs to one person. During a match: no bests, no leaderboard or name entry, no campaign, no
saved score breakdown (`ScoringBreakdownManager.borrow`), no ghost, no spectator broadcast.
Keys that would reset the run or change the table are off. Names live in memory only and are never uploaded; a
reload ends the match.

## Presentation

The backbox LCD carries the call ("SAM – 48,200 TO BEAT"). Between turns the camera takes the start screen's
whole-machine view, so the backbox is on screen above the panel. A change of lead sweeps the cabinet lights;
reduced motion and photosensitive mode skip the sweep.
