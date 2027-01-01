/**
 * A local party match: 2–4 players pass one device, and each plays one complete normal run on the
 * same table with the same session seed. The match is the turn order and the results, nothing else:
 * every turn is an ordinary run with its own score and tape, so no physics, rules or tape format
 * knows about it. Pure: no Babylon, no DOM, no storage. It lives in memory, so a reload ends it,
 * and the names never leave the device.
 */

import type { ReplayCascade } from '../cascade/daily-cascade-state'

export const MIN_PLAYERS = 2
export const MAX_PLAYERS = 4
export const MAX_NAME_LENGTH = 16

/** The table every turn plays, fixed at setup: a day or week rolling over mid-match changes nothing. */
export type PartyTable =
  /** The page's table: Classic, or the machine's own. */
  | { kind: 'vanilla' }
  /** Daily Cascade / Free Play. */
  | { kind: 'cascade'; cascade: ReplayCascade }
  /** A weekly-generator table (this week's, or a `?seed=` link's): the match seed picks it. */
  | { kind: 'weekly' }

export interface PartySetup {
  /** In turn order; a blank name becomes "Player N". */
  names: readonly string[]
  /** The session seed every turn starts from. */
  seed: number
  table: PartyTable
  /** The machine the page booted (`?machine=`), null for Classic. */
  machineId: string | null
}

/** `handover`: waiting for the next player; `playing`: their run is live; `finished`: everyone has played. */
export type PartyStage = 'handover' | 'playing' | 'finished'

export interface PartyStanding {
  name: string
  /** Null until the player has finished their turn. */
  score: number | null
  /** 1 for the leader; equal scores share a rank. Null until the player has played. */
  rank: number | null
}

/** The name in seat `seat` (0-based) as the match shows it. */
export function partyName(raw: string | undefined, seat: number): string {
  const name = (raw ?? '').replace(/\s+/g, ' ').trim()
  return Array.from(name).slice(0, MAX_NAME_LENGTH).join('').trim() || `Player ${seat + 1}`
}

export class PartyMatch {
  /** In turn order. */
  readonly players: readonly string[]
  readonly seed: number
  readonly table: PartyTable
  readonly machineId: string | null
  /** One per finished turn, in turn order. */
  private readonly scores: number[] = []
  private playing = false

  constructor(setup: PartySetup) {
    const count = setup.names.length
    if (count < MIN_PLAYERS || count > MAX_PLAYERS) {
      throw new RangeError(`a party match takes ${MIN_PLAYERS} to ${MAX_PLAYERS} players, not ${count}`)
    }
    this.players = setup.names.map(partyName)
    this.seed = setup.seed >>> 0
    this.table = setup.table
    this.machineId = setup.machineId
  }

  get stage(): PartyStage {
    if (this.playing) return 'playing'
    return this.scores.length === this.players.length ? 'finished' : 'handover'
  }

  /** The seat (0-based) that is playing or up next; `players.length` when finished. */
  get turn(): number {
    return this.scores.length
  }

  /** Who is playing or up next; null when finished. */
  get currentPlayer(): string | null {
    return this.players[this.turn] ?? null
  }

  /** The best finished score so far: what the player up has to beat. Null for the first player. */
  get scoreToBeat(): number | null {
    return this.scores.length === 0 ? null : Math.max(...this.scores)
  }

  /** Who set `scoreToBeat` (the first to reach it). */
  get leader(): string | null {
    const best = this.scoreToBeat
    return best === null ? null : this.players[this.scores.indexOf(best)] ?? null
  }

  /** The player up pressed to play: their run is starting. */
  startTurn(): void {
    if (this.stage !== 'handover') throw new Error(`no turn to start: the match is ${this.stage}`)
    this.playing = true
  }

  /** The live run ended with `score`. */
  finishTurn(score: number): void {
    if (!this.playing) throw new Error('no turn is being played')
    this.scores.push(score)
    this.playing = false
  }

  /** Best first; players still to play follow, in turn order. */
  standings(): PartyStanding[] {
    const played: PartyStanding[] = this.scores
      .map((score, seat) => ({ name: this.players[seat]!, score, rank: 1 + this.scores.filter((other) => other > score).length }))
      .sort((a, b) => b.score - a.score)
    const waiting = this.players.slice(this.scores.length).map((name) => ({ name, score: null, rank: null }))
    return [...played, ...waiting]
  }

  /** Everyone on the top score, once all have played; empty before that. */
  winners(): string[] {
    if (this.stage !== 'finished') return []
    const best = this.scoreToBeat
    return this.players.filter((_, seat) => this.scores[seat] === best)
  }

  /**
   * The same players again, the order rotated by one so someone else opens. A new seed deals new
   * luck; a weekly-generator table keeps its seed, because there the seed is the table.
   */
  rematch(seed: number): PartyMatch {
    return new PartyMatch({
      names: [...this.players.slice(1), this.players[0]!],
      seed: this.table.kind === 'weekly' ? this.seed : seed,
      table: this.table,
      machineId: this.machineId,
    })
  }
}
