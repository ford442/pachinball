import { afterEach, describe, expect, it } from 'vitest'
import { MAX_NAME_LENGTH, PartyMatch, partyName, type PartySetup } from '../src/party/party-match'
import { getDailyCascadeState, resetDailyCascadeState } from '../src/cascade/daily-cascade-state'
import { resolveRunStart, startSeed, type RunStartInput } from '../src/game/run-start'

function setup(over: Partial<PartySetup> = {}): PartySetup {
  return { names: ['Ada', 'Sam'], seed: 42, table: { kind: 'vanilla' }, machineId: null, ...over }
}

function play(match: PartyMatch, ...scores: number[]): void {
  for (const score of scores) {
    match.startTurn()
    match.finishTurn(score)
  }
}

describe('partyName', () => {
  it('trims, collapses spaces and caps the length', () => {
    expect(partyName('  Mary   Jane  ', 0)).toBe('Mary Jane')
    expect(partyName('x'.repeat(40), 0)).toHaveLength(MAX_NAME_LENGTH)
    expect(Array.from(partyName('🎱'.repeat(40), 0))).toHaveLength(MAX_NAME_LENGTH)
  })

  it('names a blank seat by its number', () => {
    expect(partyName('   ', 2)).toBe('Player 3')
    expect(partyName(undefined, 0)).toBe('Player 1')
  })
})

describe('PartyMatch', () => {
  it('takes two to four players', () => {
    expect(() => new PartyMatch(setup({ names: ['solo'] }))).toThrow(RangeError)
    expect(() => new PartyMatch(setup({ names: ['a', 'b', 'c', 'd', 'e'] }))).toThrow(RangeError)
    expect(new PartyMatch(setup({ names: ['', '', '', ''] })).players).toEqual(['Player 1', 'Player 2', 'Player 3', 'Player 4'])
  })

  it('plays the turns in order and calls out the best score so far', () => {
    const match = new PartyMatch(setup({ names: ['Ada', 'Sam', 'Lin'] }))
    expect(match.stage).toBe('handover')
    expect(match.currentPlayer).toBe('Ada')
    expect(match.scoreToBeat).toBeNull()
    expect(match.leader).toBeNull()

    match.startTurn()
    expect(match.stage).toBe('playing')
    match.finishTurn(48_200)
    expect(match.currentPlayer).toBe('Sam')
    expect(match.scoreToBeat).toBe(48_200)
    expect(match.leader).toBe('Ada')

    play(match, 1_000)
    expect(match.scoreToBeat).toBe(48_200)
    play(match, 60_000)
    expect(match.stage).toBe('finished')
    expect(match.currentPlayer).toBeNull()
    expect(match.winners()).toEqual(['Lin'])
  })

  it('refuses a turn out of order', () => {
    const match = new PartyMatch(setup())
    expect(() => match.finishTurn(1)).toThrow()
    match.startTurn()
    expect(() => match.startTurn()).toThrow()
    match.finishTurn(1)
    play(match, 2)
    expect(() => match.startTurn()).toThrow()
  })

  it('ranks the standings, sharing a rank on a tie, waiting players last', () => {
    const match = new PartyMatch(setup({ names: ['Ada', 'Sam', 'Lin', 'Bo'] }))
    play(match, 10, 30, 30)
    expect(match.standings()).toEqual([
      { name: 'Sam', score: 30, rank: 1 },
      { name: 'Lin', score: 30, rank: 1 },
      { name: 'Ada', score: 10, rank: 3 },
      { name: 'Bo', score: null, rank: null },
    ])
    expect(match.winners()).toEqual([])
    expect(match.leader).toBe('Sam')
    play(match, 5)
    expect(match.winners()).toEqual(['Sam', 'Lin'])
  })

  it('rematches with a new seed and a rotated order', () => {
    const match = new PartyMatch(setup({ names: ['Ada', 'Sam', 'Lin'], machineId: 'forge' }))
    play(match, 1, 2, 3)
    const again = match.rematch(7)
    expect(again.players).toEqual(['Sam', 'Lin', 'Ada'])
    expect(again.seed).toBe(7)
    expect(again.machineId).toBe('forge')
    expect(again.stage).toBe('handover')
    expect(again.scoreToBeat).toBeNull()
  })

  it('keeps the seed of a weekly-generator table on a rematch: the seed is the table', () => {
    const match = new PartyMatch(setup({ table: { kind: 'weekly' }, seed: 99 }))
    expect(match.rematch(7).seed).toBe(99)
  })
})

describe('a party turn at run start', () => {
  afterEach(() => resetDailyCascadeState())

  const input = (match: PartyMatch, over: Partial<RunStartInput> = {}): RunStartInput =>
    ({ replay: null, challengeSeed: null, party: match, campaign: false, playfield: false, ...over })

  function start(run: RunStartInput) {
    const machine = resolveRunStart(run)
    return { machine, seed: startSeed(machine, run) }
  }

  it('gives every turn the match seed on the vanilla table, not a seeded one', () => {
    const match = new PartyMatch(setup())
    expect(start(input(match))).toEqual({ machine: { kind: 'vanilla' }, seed: 42 })
    play(match, 1)
    expect(start(input(match))).toEqual({ machine: { kind: 'vanilla' }, seed: 42 })
  })

  it('pins the cascade table whatever is selected, and gives the selection back', () => {
    const daily = getDailyCascadeState()
    daily.setMode('weekly')
    const cascade = { mode: 'daily' as const, seed: 5, seedId: 'daily-2020-01-01' }
    const match = new PartyMatch(setup({ table: { kind: 'cascade', cascade } }))
    expect(start(input(match))).toEqual({ machine: { kind: 'cascade' }, seed: 42 })
    // An old day stays that day for the whole match.
    expect(daily.describeForReplay()).toEqual(cascade)
    daily.endReplay()
    expect(daily.getMode()).toBe('weekly')
  })

  it('plays a weekly-generator table picked by the match seed', () => {
    const match = new PartyMatch(setup({ table: { kind: 'weekly' }, seed: 1234 }))
    expect(start(input(match))).toEqual({ machine: { kind: 'weekly', seed: 1234 }, seed: 1234 })
  })

  it('yields to a replay', () => {
    const match = new PartyMatch(setup())
    expect(start(input(match, { replay: { seed: 3 } })).seed).toBe(3)
  })
})
