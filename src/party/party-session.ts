/**
 * A party match running in the game (loaded on first use): which starts are turns, what a turn's
 * game over does, the screens between turns and the show on the backbox and cabinet.
 *
 * A turn is a normal run with its own score and tape. What makes it a party turn is only what it
 * does not do: no personal best, scoring breakdown, leaderboard, live broadcast or challenge ghost.
 * Nothing here is stored or sent; the match and its names live until the page is left.
 */

import { getDailyCascadeState } from '../cascade/daily-cascade-state'
import { randomU32Seed } from '../core/seeded-rng'
import { createTimerScope } from '../core/timers'
import { getScoringBreakdownManager } from '../game-elements/scoring-breakdown'
import { refreshDailyCascadeUI } from '../game/daily-cascade-ui'
import { getChallengeSystem } from '../replay/challenge-system'
import type { ReplayWorldFingerprint } from '../replay/replay-snapshot'
import { runPlayfieldOf } from '../table/playfield'
import { PartyMatch, type PartyTable } from './party-match'
import type { PartyContext } from './party-menu'
import { formatScore, PartyScreen } from './party-screen'
import { partyStyles } from './party-styles'

/** How long a turn's opening call and a lead change stay on the backbox. */
const CALL_MS = 6000
const LEAD_MS = 3500
/** Each colour of the lead-change sweep; three in a row stay within the 2 Hz flash cap. */
const SWEEP_STEP_MS = 500

/** The table a match started now plays, and its seed: what a single-player start would play. */
function pickTable(context: PartyContext): { table: PartyTable; seed: number } {
  const vanilla = { table: { kind: 'vanilla' } as const, seed: randomU32Seed() }
  // A machine that brings its own table plays it whatever the menu says (#658).
  if (runPlayfieldOf(context.machine?.playfield)) return vanilla
  const daily = getDailyCascadeState()
  const mode = daily.getMode()
  if (mode === 'weekly') return { table: { kind: 'weekly' }, seed: daily.getModeSeed() }
  if (mode === 'daily' || mode === 'free') {
    const cascade = daily.describeForReplay()
    return cascade ? { table: { kind: 'cascade', cascade }, seed: vanilla.seed } : vanilla
  }
  // `?seed=` / `?challenge=` picks a weekly-generator table on the vanilla start.
  const linked = getChallengeSystem().getActiveChallenge()?.seed
  return linked == null ? vanilla : { table: { kind: 'weekly' }, seed: linked >>> 0 }
}

export class PartySession {
  private match: PartyMatch | null = null
  private readonly timers = createTimerScope()
  private readonly screen: PartyScreen
  /** The hand-over was pressed: the next `startGame` is that turn. */
  private requested = false
  /** The turn in play, from its start to its game over. */
  private turn: AbortController | null = null
  /** The first turn's frame 0: every later turn starts from the same world. */
  private start: ReplayWorldFingerprint | null = null
  private hud: HTMLElement | null = null
  private style: HTMLStyleElement | null = null
  private clearCall = 0

  constructor(private readonly context: PartyContext) {
    this.screen = new PartyScreen({ signal: context.signal, timers: this.timers, frames: context.frames })
    context.signal.addEventListener('abort', () => this.dispose(), { once: true })
  }

  isActive(): boolean {
    return this.match !== null
  }

  isOpen(): boolean {
    return this.screen.isOpen()
  }

  /** "Party match": the setup screen. */
  open(): void {
    if (this.match || this.screen.isOpen() || this.context.signal.aborted) return
    this.mountStyle()
    let starting = false
    this.screen.showSetup((names) => {
      if (starting) return
      starting = true
      // A linked challenge picks the table: wait for it, like a single-player start does.
      void getChallengeSystem().whenReady().then(() => {
        if (this.context.signal.aborted || this.match || !this.screen.isOpen()) return
        this.begin(new PartyMatch({ names, ...pickTable(this.context), machineId: this.context.machine?.id ?? null }))
      })
    }, () => this.screen.close())
  }

  claimStart(): PartyMatch | 'refused' | null {
    // Behind the setup screen no single-player run may start either.
    if (!this.match) return this.screen.isOpen() ? 'refused' : null
    if (!this.requested) return 'refused'
    this.requested = false
    this.screen.close()
    getScoringBreakdownManager().borrow()
    this.context.stopGhost()
    this.context.prepareSharedStart(this.start)
    this.openTurn(this.match)
    return this.match
  }

  endTurn(score: number): boolean {
    const match = this.match
    if (!match) return false
    // A second game over of the same turn: already counted.
    if (!this.turn) return true
    const tape = this.context.stopRecording(score)
    this.start ??= tape
    this.closeTurn()
    match.finishTurn(score)
    if (match.stage === 'finished') this.showResult(match)
    else this.showHandover(match)
    return true
  }

  confirmLeave(): void {
    const match = this.match
    if (!match || (this.screen.isOpen() && !this.turn && match.stage === 'finished')) return
    // Back to where the question was asked from: the hand-over, or the paused turn.
    const stay = () => (this.turn ? this.screen.close() : this.showHandover(match))
    this.screen.show({
      title: 'Leave the match?',
      note: 'The scores of this match will be lost.',
      buttons: [
        { id: 'stay', label: 'Keep playing', primary: true, onPress: stay },
        { id: 'leave', label: 'Leave match', onPress: () => this.leave() },
      ],
      onBack: stay,
    })
  }

  // ---------------------------------------------------------------- turns

  private begin(match: PartyMatch): void {
    this.match = match
    this.start = null
    document.body.classList.add('party-active')
    this.showHandover(match)
  }

  private showHandover(match: PartyMatch): void {
    const name = match.currentPlayer!
    const target = match.scoreToBeat
    this.context.showBackbox()
    this.announce(this.callFor(match))
    this.screen.show({
      backbox: true,
      title: `Pass to ${name}`,
      target: target === null ? 'First turn: set the score to beat' : `${formatScore(target)} to beat`,
      standings: target === null ? undefined : match.standings(),
      armed: true,
      buttons: [
        { id: 'play', label: `Start ${name}’s turn`, primary: true, onPress: () => this.play(match) },
        { id: 'leave', label: 'Leave match', onPress: () => this.confirmLeave() },
      ],
      onBack: () => this.confirmLeave(),
    })
  }

  private play(match: PartyMatch): void {
    if (this.match !== match || match.stage !== 'handover') return
    match.startTurn()
    this.requested = true
    void this.context.startGame()
  }

  private openTurn(match: PartyMatch): void {
    const turn = new AbortController()
    this.turn = turn
    this.announce(this.callFor(match), CALL_MS)

    const name = match.currentPlayer!
    const target = match.scoreToBeat
    const hud = document.createElement('div')
    hud.className = 'party-hud'
    hud.id = 'party-hud'
    hud.setAttribute('role', 'status')
    hud.textContent = target === null ? `${name} · set the score` : `${name} · ${formatScore(target)} to beat`
    ;(document.getElementById('game-cabinet') ?? document.body).appendChild(hud)
    this.hud = hud

    if (target === null) return
    let leading = false
    this.context.frames.register({
      phase: 'hud',
      name: 'party-lead',
      update: () => {
        // Not before the run is live: until then the score is still the last turn's.
        if (leading || !this.context.isPlaying() || this.context.score() <= target) return
        leading = true
        hud.textContent = `${name} · new leader!`
        this.announce(`${name.toUpperCase()} TAKES THE LEAD`, LEAD_MS)
        this.sweep()
      },
    }, { signal: turn.signal })
  }

  private closeTurn(): void {
    this.turn?.abort()
    this.turn = null
    this.hud?.remove()
    this.hud = null
  }

  // ---------------------------------------------------------------- show

  /** "SAM – 48,200 TO BEAT". */
  private callFor(match: PartyMatch): string {
    const name = match.currentPlayer!.toUpperCase()
    const target = match.scoreToBeat
    return target === null ? `${name} – SET THE SCORE` : `${name} – ${formatScore(target)} TO BEAT`
  }

  private announce(text: string, forMs?: number): void {
    this.timers.clearTimeout(this.clearCall)
    this.context.announce(text)
    if (forMs !== undefined) this.clearCall = this.timers.setTimeout(() => this.context.announce(''), forMs)
  }

  private sweep(): void {
    if (this.context.prefersCalm()) return
    const colours = ['rare', 'common', 'legendary'] as const
    colours.forEach((rarity, i) => {
      this.timers.setTimeout(() => this.context.burst(rarity, SWEEP_STEP_MS), i * SWEEP_STEP_MS)
    })
  }

  private showResult(match: PartyMatch): void {
    const winners = match.winners()
    const best = formatScore(match.scoreToBeat!)
    const tie = winners.length > 1
    const names = winners.length > 2 ? `${winners.slice(0, -1).join(', ')} and ${winners.at(-1)!}` : winners.join(' and ')
    this.announce(tie ? `TIE AT ${best}` : `${names.toUpperCase()} WINS – ${best}`)
    const done = () => this.leave()
    this.context.showBackbox()
    this.screen.show({
      backbox: true,
      title: tie ? `It’s a tie: ${names}` : `${names} wins!`,
      target: `${best} points`,
      standings: match.standings(),
      armed: true,
      buttons: [
        { id: 'rematch', label: 'Rematch', primary: true, onPress: () => this.begin(match.rematch(randomU32Seed())) },
        { id: 'done', label: 'Done', onPress: done },
      ],
      onBack: done,
    })
  }

  // ---------------------------------------------------------------- end

  /** Done, or Leave: the match is forgotten and the player's own game is as they left it. */
  private leave(): void {
    if (this.turn) this.context.stopRecording(this.context.score())
    this.teardown()
    this.context.returnToMenu()
  }

  private teardown(): void {
    this.closeTurn()
    this.screen.close()
    this.timers.clear()
    this.match = null
    this.start = null
    this.requested = false
    this.context.prepareSharedStart(null)
    this.context.announce('')
    getScoringBreakdownManager().giveBack()
    getDailyCascadeState().endReplay()
    refreshDailyCascadeUI()
    document.body.classList.remove('party-active')
  }

  private mountStyle(): void {
    if (this.style) return
    this.style = document.createElement('style')
    this.style.textContent = partyStyles()
    document.head.appendChild(this.style)
  }

  private dispose(): void {
    this.closeTurn()
    this.screen.close()
    this.timers.dispose()
    this.match = null
    this.style?.remove()
    this.style = null
    document.body.classList.remove('party-active')
  }
}
