/**
 * The start of a run, as gameplay sees it: which table it plays on, the rules it plays under and the
 * state it starts from.
 * Shared by the game (`GameLifecycle.startGame` / `GameDelegates.applyDailyCascadeOnStart`) and the
 * headless replay runner (#528, `src/sim/headless-host.ts`), so a replay starts on the same table,
 * seed and numbers in Node as in the browser. No Babylon, no DOM.
 */

import { getDailyCascadeState } from '../cascade/daily-cascade-state'
import type { FeederKey, TableLayout } from '../cascade/daily-cascade-layout'
import { resolveStartMachine, type StartMachine } from '../cascade/start-machine'
import { initSessionRng, randomU32Seed } from '../core/seeded-rng'
import type { BallType } from '../config'
import { LEGACY_RULES_HASH, VANILLA_RULES_HASH, runRulesOf, vanillaRunRules, type RunRules } from '../rules'
import type { MachineDescriptor } from '../schemas/machine'
import { playfieldFeeders, type TablePlayfield } from '../table/playfield'
import { freshNudgeState, type NudgeState } from './physics/types'
import type { PartyMatch } from '../party/party-match'

/** What `resolveRunStart` needs to know about the run being started. */
export interface RunStartInput {
  /** The tape being replayed, or null for a live game. */
  replay: { seed: number; machine?: 'weekly'; cascade?: Parameters<ReturnType<typeof getDailyCascadeState>['beginReplay']>[0] } | null
  /** A `?challenge=` link's seed (live games only). */
  challengeSeed: number | null
  /** A party match's turn (live games only): the seed and table every player of the match gets. */
  party?: Pick<PartyMatch, 'seed' | 'table'> | null
  /** The campaign was selected from the menu (live games only). */
  campaign: boolean
  /** The run's rules carry a playfield (#658): the machine's table, whatever the menu or a link selects. */
  playfield: boolean
}

/**
 * Pick the machine a run starts on and borrow (or give back) the cascade state for a replay.
 * Returns the machine; a weekly one still needs `getDailyCascadeState().loadWeekly()` awaited before
 * `startSeed` / `applyMachineOnStart`.
 */
export function resolveRunStart(input: RunStartInput): StartMachine {
  const dailyState = getDailyCascadeState()
  // A replay plays on the cascade table it was recorded on, whatever this
  // player has selected; their own next game gets their selection back (#444).
  if (input.replay) dailyState.beginReplay(input.replay.cascade ?? null)
  else if (input.party) {
    // The match's table, borrowed the same way for each of its turns; the match gives it back when it ends.
    const { table, seed } = input.party
    dailyState.beginReplay(table.kind === 'cascade' ? table.cascade : null)
    return table.kind === 'weekly' ? { kind: 'weekly', seed } : { kind: table.kind }
  } else {
    dailyState.endReplay()
    // Back to vanilla before the run is named: its tape and its board must not cite a seeded table it never played.
    if (input.playfield) dailyState.setMode('vanilla')
  }
  return resolveStartMachine({
    mode: dailyState.getMode(),
    modeSeed: dailyState.getModeSeed(),
    replay: input.replay ? { seed: input.replay.seed, machine: input.replay.machine } : null,
    challengeSeed: input.challengeSeed,
    campaign: input.campaign,
    playfield: input.playfield,
  })
}

/** The session seed for this run (`initSessionRng` is the caller's: it runs right after). */
export function startSeed(machine: StartMachine, input: RunStartInput): number {
  const dailyState = getDailyCascadeState()
  if (input.replay) return input.replay.seed ?? randomU32Seed()
  if (input.party) return input.party.seed
  if (machine.kind === 'weekly') return machine.seed
  if (machine.kind === 'cascade' && dailyState.getMode() === 'daily') {
    const layout = dailyState.ensureLayout()
    return layout ? layout.seed : randomU32Seed()
  }
  // `?seed=` / `?challenge=seed:target` share links (#343): the same seed
  // must give the same session RNG streams, or a challenge is not a challenge.
  return input.challengeSeed ?? randomU32Seed()
}

export { initSessionRng }

/** The table pieces a machine changes when a run starts. */
export interface MachineStartTable {
  /** Dispose and rebuild the bumpers, pachinko pins and playfield elements (null: the vanilla ones, and none). */
  rebuildMutableToys(layout: TableLayout | null, playfield?: TablePlayfield | null): void
  /** Turn each feeder's gameplay on or off (null: all on). */
  applyFeederGameplayFlags(flags: Record<FeederKey, boolean> | null): void
  /** The world changed: rebuild the physics controller's handle caches (and the C++ export). */
  rebuildHandleCaches(): void
}

/**
 * Rebuild the mutable toys (bumpers, pachinko field, a machine's playfield elements) and arm the
 * feeders for the machine this game starts on. A `playfield` table is rebuilt on every start, like a
 * seeded one, and marks the table as changed so the next vanilla run puts today's back. Runs after
 * the session RNG is seeded and before the first physics step, so the C++ world is re-exported
 * before the frame-0 fingerprint.
 */
export function applyMachineOnStart(machine: StartMachine, table: MachineStartTable | null, playfield: TablePlayfield | null = null): void {
  const state = getDailyCascadeState()

  if (machine.kind === 'vanilla') {
    state.clearWeekly()
    if (playfield) {
      if (table) buildPlayfieldTable(table, playfield)
      return
    }
    if (state.wasMutatorApplied()) {
      table?.rebuildMutableToys(null)
      table?.applyFeederGameplayFlags(null)
      table?.rebuildHandleCaches()
      state.markMutatorApplied(false)
    }
    return
  }

  let layout: TableLayout | null
  if (machine.kind === 'weekly') {
    layout = state.weeklyLayout(machine.seed)
  } else {
    state.clearWeekly()
    layout = state.ensureLayout()
  }
  if (!layout || !table) return
  table.rebuildMutableToys(layout)
  table.applyFeederGameplayFlags(layout.feedersEnabled)
  table.rebuildHandleCaches()
  state.markMutatorApplied(true)
}

/**
 * Put a machine's playfield on the table: at the start of every run on it, and once at boot so the
 * menu already shows the table that will be played.
 */
function buildPlayfieldTable(table: MachineStartTable, playfield: TablePlayfield): void {
  table.rebuildMutableToys(null, playfield)
  table.applyFeederGameplayFlags(playfieldFeeders(playfield))
  table.rebuildHandleCaches()
  getDailyCascadeState().markMutatorApplied(true)
}

/** The per-run numbers a new game starts from. */
export interface RunStateHost {
  score: number
  lives: number
  comboCount: number
  comboTimer: number
  goldBallStack: Array<{ type: BallType; timestamp: number }>
  powerupActive: boolean
  powerupTimer: number
  nudgeState: NudgeState
  tiltActive: boolean
}

/**
 * Reset the run's numbers: score, lives, combo, gold stack, power-up, nudge / tilt. A new game starts
 * untilted with no nudge history; a stale cooldown or penalty from the last game must not reach this
 * one's tape.
 */
export function resetRunState(host: RunStateHost): void {
  host.score = 0
  host.lives = 3
  host.comboCount = 0
  host.comboTimer = 0
  host.goldBallStack = []
  host.powerupActive = false
  host.powerupTimer = 0
  host.nudgeState = freshNudgeState()
  host.tiltActive = false
}

/**
 * Put a fresh ball in the shooter lane (`PhysicsHost.resetBall`): plunger back to rest, multiball
 * collapsed to one ball, the ball respawned. The game adds the input manager's charge cancel, the
 * equipped rewards and the HUD around it.
 */
export function resetPlayBall(
  inputActions: { resetPlungerState(): void } | null,
  ballManager: { removeExtraBalls(): void; resetBall(): void } | null,
): void {
  inputActions?.resetPlungerState()
  ballManager?.removeExtraBalls()
  ballManager?.resetBall()
}

/** The rules a run plays under, or why a replay's cannot be played. */
export type RunRulesResolution = { ok: true; rules: RunRules; hash: string } | { ok: false; reason: string }

/**
 * The rules a run plays under (#556), its table included when the machine has a playfield (#658). A
 * live run plays its machine's rules (the vanilla rules without a machine). A replay plays its
 * tape's: the rules it carries inline — validated — or, when it carries none, this build's vanilla
 * rules; either way they must hash to the `rulesHash` the tape names, or the replay is refused
 * (`rules-mismatch`) rather than played under rules it never saw.
 *
 * Async only for rules that are not vanilla: the hashing and the rules schema are lazy chunks.
 */
export async function resolveRunRules(input: {
  replay: { rulesHash?: string; rules?: Record<string, unknown> } | null
  machine: Pick<MachineDescriptor, 'rules' | 'playfield'> | null
}): Promise<RunRulesResolution> {
  const { replay, machine } = input
  if (!replay) {
    if (!machine) return { ok: true, rules: vanillaRunRules(), hash: VANILLA_RULES_HASH }
    const rules = runRulesOf(machine)
    const { rulesHash } = await import('../rules/rules-digest')
    return { ok: true, rules, hash: rulesHash(rules) }
  }
  const named = replay.rulesHash ?? LEGACY_RULES_HASH
  if (replay.rules === undefined) {
    if (named === VANILLA_RULES_HASH) return { ok: true, rules: vanillaRunRules(), hash: named }
    return {
      ok: false,
      reason: `the tape was played under rules ${named.slice(0, 12) || '(none named)'} and does not carry them; this build's vanilla rules are ${VANILLA_RULES_HASH.slice(0, 12)}`,
    }
  }
  const [{ RunRulesSchema }, { formatSchemaIssues, parseWith }, { rulesHash }] = await Promise.all([
    import('../schemas/rules'),
    import('../schemas/schema-kit'),
    import('../rules/rules-digest'),
  ])
  const parsed = parseWith(RunRulesSchema, replay.rules)
  if (!parsed.ok) return { ok: false, reason: `the tape's rules are invalid: ${formatSchemaIssues(parsed.errors)}` }
  const hash = rulesHash(parsed.value)
  if (hash !== named) {
    return { ok: false, reason: `the tape's rules hash to ${hash.slice(0, 12)}, but it names ${named.slice(0, 12) || '(none)'}` }
  }
  return { ok: true, rules: parsed.value, hash }
}

/** What the run's rules are handed to. */
export interface RunRulesTarget {
  scoringBridge: { setRules(rules: RunRules, hash: string): void } | null
  ballManager: { setEconomy(economy: { weights: RunRules['balls']['weights']; points: RunRules['balls']['points'] }): void } | null
}

/**
 * Hand a run its rules: the scoring program (a fresh `RulesEngine`) and the ball economy. Runs before
 * the first ball of the run is spawned.
 */
export function applyRunRules(target: RunRulesTarget, rules: RunRules, hash: string): void {
  target.scoringBridge?.setRules(rules, hash)
  target.ballManager?.setEconomy({ weights: rules.balls.weights, points: rules.balls.points })
}
