# Rules (#556)

A machine's **rules** say what a run is worth: the ball economy, the fever
threshold, and — since rules v2 — the scoring **program**. Rules are data
(`MachineDescriptor.rules`, schema `src/schemas/rules.ts` +
`src/schemas/rules-program.ts`, editor completion from
`public/schemas/rules.json`), every run plays them, and every tape names them.

| Part | What | Since |
|------|------|-------|
| `balls.weights` / `balls.points` | spawn weights and collect points per ball type | v1 |
| `balls.feverMultipliers` | gold-ball multiplier while the backbox is in FEVER | v1 |
| `fever.threshold` | `rules.feverThreshold` in a program | v1 |
| `cascade.weekly` | the weekly machine's seeded table (not scoring: not in the hash) | v1 |
| `program` | counters, timers, modes and event handlers; absent → the vanilla program | v2 |

A v1 rules object is a valid v2 one: without `program` a machine plays the
vanilla program (`src/rules/vanilla.ts`) — the scoring the game has always
had, written as data. The golden tapes replay bit-identical under it
(`npm run verify:replay`, `npm run verify:replay:node`), which is what proves
the port faithful.

## The program

```json
{
  "counters": { "lanes": { "initial": 0 } },
  "timers": { "window": { "ticks": 300 } },
  "modes": { "onFire": { "ticks": 1200, "multiplier": 2 } },
  "handlers": [
    { "on": "lane", "do": [{ "add": { "counter": "lanes", "value": 1 } }, { "startTimer": "window" }] },
    { "on": "lane", "if": [{ "gte": ["counter.lanes", 3] }], "do": [{ "startMode": "onFire" }, { "set": { "counter": "lanes", "value": 0 } }] },
    { "on": "timer", "id": "window", "do": [{ "set": { "counter": "lanes", "value": 0 } }] }
  ]
}
```

A handler names an event (`on`), optionally narrows it (`id`, `kind`), tests
conditions (`if`, all must hold) and runs actions (`do`) in order. Handlers
for one event run in declaration order, and each one's conditions are read
when it is reached — after the earlier handlers' actions. Order is behaviour.

### Events

| `on` | Raised when | `id` / `kind` | `event.<field>` |
|------|-------------|---------------|-----------------|
| `bumper` | a ball hits a pop bumper (low; a high ball is a hologram catch) | — | `combo`, `chainMultiplier`, `chainBonus` |
| `target` | a target goes down | target id (`catcher`: the pachinko catcher) / its bank | — |
| `bankComplete` | the last standing target of a bank goes down | bank | — |
| `magnetCapture` | a magnet has held a ball for its `holdTicks` | magnet id | — |
| `spinner` | a ball hits a spinner | — | — |
| `lane` | a ball rolls over a lane (once per lane per launch) | lane id / lane kind | — |
| `drain` | a ball drains | — | `primary` (1 / 0) |
| `saucer` | a ball trap catches a ball | — | — |
| `gate`, `launcher` | a moving gate opens / a launcher fires | — | — |
| `goldCollect` | a gold ball is collected at the drain | — / ball type | `goldBalls` (session total), `jackpot` (1 / 0) |
| `jackpot` | a jackpot starts (any source) | — | — |
| `comboExpire` | the combo window runs out (not on a drain) | — | `finalCombo` |
| `timer` | a program timer reaches zero | timer name | — |
| `modeEnd` | a program mode ends (its ticks, or `endMode`) | mode name | — |

The other playfield primitives (#556 Slice 2: `launch`, spinner revolutions)
are not built yet.

#### Targets and banks

A machine's playfield places targets, alone or in a `bank`
(docs/MACHINES.md). A hit on a standing target resolves on its own tick, in
this order:

1. the target goes down, and whether that completes its bank is decided;
2. every `target` handler runs (`id` = the target, `kind` = its bank);
3. if the hit completed the bank, every `bankComplete` handler runs
   (`id` = the bank).

What the `target` handlers do cannot change step 3: a bank they reset has
still been completed. A second ball on the same target in the same step finds
it down and raises nothing.

A banked target stays down until `resetBank` or the next run, so a program
that uses a bank has to reset it. For a pause between the two, go through a
timer:

```json
{
  "timers": { "rearm": { "ticks": 180 } },
  "handlers": [
    { "on": "target", "kind": "fire", "do": [{ "award": { "points": 250, "source": "fire-target:{id}" } }] },
    { "on": "bankComplete", "id": "fire", "do": [{ "award": { "points": 5000, "source": "bank:{id}" } }, { "startTimer": "rearm" }] },
    { "on": "timer", "id": "rearm", "do": [{ "resetBank": "fire" }] }
  ]
}
```

The **vanilla program** answers every `target` with 500 points, an extra ball
and REACH, whichever target it was, and has no `bankComplete` handler. A
machine with targets will usually want its own program.

#### Magnets

A machine's playfield places magnets, each with an `id` (docs/MACHINES.md).
They are off until an action switches one on:

- `{ "magnetOn": "forge" }` until told otherwise, `{ "magnetOff": "forge" }`;
- `{ "magnetPulse": { "magnet": "forge", "ticks": 1800 } }` for 1800 fixed
  steps. The last word wins: a pulse on a running magnet restarts its clock.

A magnet holds on to a ball until it is switched off, so `magnetCapture` is
the program's cue to let go. It is raised once per hold, on the step the ball
has been inside the hold radius for `holdTicks` steps in a row, and the same
ball can raise it again only after leaving or after the magnet was off. Its
ball is the one a `kickback` pushes:

```json
{ "on": "magnetCapture", "id": "forge", "do": [
  { "magnetOff": "forge" }, { "resetBank": "fire" }, { "kickback": { "impulse": [-9, 0, -10.5] } }
] }
```

Magnets run before the program's timers on each step: a timer as long as a
pulse, started with it, expires on the step the pulse ends, and a capture on
that last step still comes first.

A program that leaves a magnet on and never answers the capture does not hang
the game: a ball that has not moved for 5 s is reset, like any stuck ball.

### Values

A value is a number or a reference: `event.<field>`, `counter.<name>`,
`timer.<name>` (ticks left), `rules.feverThreshold`. The schema rejects a
reference to an undeclared counter / timer and an `event.<field>` the
handler's event does not carry.

### Conditions

One-key objects: `eq` / `ne` / `gt` / `gte` / `lt` / `lte` `[value, value]`,
`in` `[value, [numbers]]`, `flag` / `notFlag`, `lit` / `unlit` (lamps),
`mode` / `notMode`, `display` / `notDisplay` (`idle` | `reach` | `fever` | `jackpot`).

### Actions

| Action | Does |
|--------|------|
| `award { points, scale?, source, tally? }` | `round(points × Π scale)` base points; the game then applies multiball × combo × the program's multiplier. A factor is a value or `{ tier: { of, per } }` = `floor(of / per) + 1`. `source` may use `{id}` / `{kind}`. `tally` also counts the base toward the end-of-ball bonus. |
| `comboHit` | count a hit toward the rolling combo multiplier (an award after it sees the new multiplier) |
| `add` / `set { counter, value }` | counters |
| `setFlag` / `clearFlag`, `light` / `unlight` | flags; lamps (a lamp change is also a cue) |
| `startMode` / `endMode` | push a mode (restart its clock if running) / pop it (raises `modeEnd`) |
| `startTimer` / `stopTimer` | arm a timer for its `ticks` / disarm it |
| `resetBank` | stand a bank's downed targets up again (the machine schema requires the playfield to have the bank) |
| `multiplier` | the playfield multiplier (× every active mode's) |
| `multiball { balls, reason }`, `addBalls` | start a chain multiball / add balls |
| `ballSave { ticks }` | one ball save, good for `ticks` fixed steps |
| `magnetOn` / `magnetOff`, `magnetPulse { magnet, ticks }` | switch a magnet (the machine schema requires the playfield to have it) |
| `kickback { impulse }` | push the event's ball: `[x, y, z]`, the speed it gains; a lighter ball (a small gold one) gains the same |
| `display` | set the backbox state |
| `emit` | `fever:start` / `fever:end` / `reach:start` / `jackpot:start` on the EventBus |
| `cue` | presentation only: `lighting`, `atmosphere`, `beep`, `bloom`, `goldPulse`, `haptic`, `message` |

### Playfield lamp inserts

`light` / `unlight` draw persistent inserts on the **drawn deck**. An off lamp is a dim version of its colour. Placement
is presentation data on the machine, **outside `rules`**:

```json
{
  "lamps": {
    "lock": { "x": 0, "z": 3, "radius": 0.6, "color": "#ffd700" }
  }
}
```

An explicit placement wins; otherwise a lamp whose name matches a
`GameConfig.table.laneSensors` id (such as `inlane-left`) uses its x/z.
Unplaced names are not drawn and warn once per id. Coordinates are local to
`playfieldGroup`, with inserts at y = -0.93, just above the deck at -1.
The deck is drawn flat, so x/z line up with the ball's physics position. Defaults are radius 0.45 and palette cyan.
See docs/MACHINES.md for validation limits.

The board loads lazily only for a **run program** containing `light`, including
a replay's inline rules. Cues mark it dirty; it pulls `isLit` from the current
engine, and a new engine resets the board on every run (including game-over
and pause restarts), without relying on `game:start`. Adventure hides the
inserts and restores their current state on return.

Drawn transitions are coalesced to at most `flashFrequencyMax` cycles/second
(two edges per cycle): at most 2 Hz, or 1 Hz with reduced motion or
photosensitive mode. A capped lamp still settles to its latest true state
without another cue. This is presentation only: the rules state, scoring,
physics, `rulesHash`, replays and headless simulation are unchanged.

### Determinism

`RulesEngine` (`src/rules/rules-engine.ts`) is pure TypeScript — no Babylon,
no DOM, no wall clock. Timers and modes count **fixed steps**
(`ScoringBridge.tickRules`, once per tick in `StepGameplay`), named state is
iterated in sorted-name order (never insertion order, so two rulesets with
the same canonical JSON behave the same), and cues go out as `rules:cue`,
which only the rendered game's `GamePhysicsController` draws: a cue can never
move a ball or a score. The headless replay runner runs the same engine, so
`verify:replay:node` covers it.

An action that raises an event (`endMode`, an `emit: jackpot:start` the game
routes back as `jackpot`) runs that event's handlers at once, nested. Nesting
deeper than 16 throws: a looping ruleset is a broken machine, and the throw is
a sim fault (the run goes unranked; a strict playback rejects it).

## `rulesHash`

`rulesHash` = SHA-256 (hex) of the run rules — `{ balls, fever, program }`
with the program resolved, `cascade` left out, plus `playfield` for a machine
with its own table (#658, docs/MACHINES.md) — as canonical JSON (keys
sorted at every level; `src/rules/rules-digest.ts`, a lazy chunk). Key order
never changes it; any scoring field does, and so does any collider of the
playfield: the same rules on another table are another board. The playfield
is hashed as it is played (`runPlayfieldOf`: defaults filled, colours
dropped), and is absent when a machine has none, so today's hashes stand. The vanilla rules' hash is pinned
(`VANILLA_RULES_HASH` in `src/rules/rules-hash.ts`), so a vanilla run never
hashes; `tests/rules-hash.test.ts` recomputes it.

- **Tape.** Replay schema 4 records `rulesHash`, and the rules themselves
  (`rules`) when they are not the recording build's vanilla rules. A tape
  older than schema 4 reads as `LEGACY_RULES_HASH` — the vanilla rules of
  #556, frozen: when the vanilla rules change, old tapes are refused
  (`rules-mismatch`) rather than replayed under rules they never saw.
- **Replay.** `resolveRunRules` (`src/game/run-start.ts`, shared by the game
  and the headless host) plays a tape under its inline rules — validated —
  or the vanilla ones, and refuses it (`ReplayRunner.reject('rules-mismatch')`)
  when they do not hash to what the tape names.
- **Submission and boards.** `submit-replay` requires a well-formed
  `rulesHash` from schema 4; `submit-score` takes `rules_hash`. A board is
  `(map_id, rules_hash)`: the same table under other rules is another board.
  The database refuses a score naming other rules than its replay's or its
  challenge's (docs/API_CONTRACT.md).
- **Verifier.** `judge.mjs` `precheck` rejects a run whose score, challenge
  and tape do not name the same rules; the replay itself rejects a tape whose
  rules do not hash to its `rulesHash`.

If `tests/rules-hash.test.ts` fails on the pinned `VANILLA_RULES_HASH`, the
vanilla rules changed (a tuning number, a handler). In the same PR: set
`VANILLA_RULES_HASH` to the new hash and re-record the golden tapes under the
new rules (`npm run record:replay`; they are schema 4 and name it). Old tapes
were played under the old rules, so `LEGACY_RULES_HASH` never changes; drop
the assertion that it equals the vanilla hash.
