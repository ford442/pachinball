/**
 * The entry-chunk half of party mode: the "Party match" buttons, and what the game asks about a
 * match (may this start run, whose was that game over). The match, its screens and its show load
 * on first use (`party-session.ts`). A small context object the `Game` owns, like the machine menu.
 */

import type { FrameSystem } from '../core/frame-scheduler'
import type { ReplayWorldFingerprint } from '../replay/replay-snapshot'
import type { MachineDescriptor } from '../schemas/machine'
import type { PartyMatch } from './party-match'
import type { PartySession } from './party-session'

export interface PartyContext {
  readonly signal: AbortSignal
  readonly frames: { register(system: FrameSystem, options: { signal: AbortSignal }): unknown }
  readonly machine: Pick<MachineDescriptor, 'id' | 'playfield'> | null
  isCampaignSelected(): boolean
  isReplaying(): boolean
  isPlaying(): boolean
  /** The live run's score. */
  score(): number
  startGame(): Promise<void>
  /** Leave whatever is on the table and show the start screen. */
  returnToMenu(): void
  /** End the live recording and hand back its tape (the last one, when none is live). */
  stopRecording(score: number): ReplayWorldFingerprint | null
  /** `SimPhysicsController.prepareSharedStart`. */
  prepareSharedStart(start: ReplayWorldFingerprint | null): void
  /** A challenge's race ghost has no place in a party turn. */
  stopGhost(): void
  /** A big call on the backbox LCD; empty clears it. */
  announce(text: string): void
  /** Frame the whole machine, backbox included (the start screen's view), until the next run. */
  showBackbox(): void
  /** A short colour sweep of the cabinet lights. */
  burst(rarity: 'common' | 'rare' | 'legendary', durationMs: number): void
  /** Reduced motion or photosensitive mode: no light show. */
  prefersCalm(): boolean
  onError(message: string): void
}

export class PartyMenu {
  private session: PartySession | null = null

  constructor(private readonly context: PartyContext) {}

  bind(): void {
    const { signal } = this.context
    document.addEventListener('click', (event) => {
      if (event.target instanceof Element && event.target.closest('[data-open-party]')) void this.open()
    }, { signal })
    // Runs after the mode select's own listener, which records the campaign choice.
    document.getElementById('cascade-mode')?.addEventListener('change', () => this.refresh(), { signal })
    this.refresh()
  }

  /** A match is on: from its first hand-over until Done or Leave. */
  isActive(): boolean {
    return this.session?.isActive() ?? false
  }

  /** A party screen is up: no key, pad button or tap reaches the game. */
  isOpen(): boolean {
    return this.session?.isOpen() ?? false
  }

  /**
   * `startGame` asks first. The match when this start is a turn of it, 'refused' when a match is on
   * and it is not, null for a single-player start.
   */
  claimStart(): PartyMatch | 'refused' | null {
    return this.session?.claimStart() ?? null
  }

  /** The game is over: true when it was a match's, which then keeps the score (nothing else does). */
  endTurn(score: number): boolean {
    return this.session?.endTurn(score) ?? false
  }

  /** "Leave match" in the pause menu. */
  confirmLeave(): void {
    this.session?.confirmLeave()
  }

  /** Matches are not played in the campaign or while a replay is on. */
  refresh(): void {
    const offered = !this.context.isCampaignSelected() && !this.context.isReplaying()
    for (const button of document.querySelectorAll<HTMLElement>('[data-open-party]')) button.hidden = !offered
  }

  private async open(): Promise<void> {
    const { signal } = this.context
    if (this.context.isCampaignSelected() || this.context.isReplaying()) return
    try {
      if (!this.session) {
        const { PartySession } = await import('./party-session')
        if (signal.aborted) return
        this.session ??= new PartySession(this.context)
      }
      this.session.open()
    } catch (err) {
      console.warn('[party] screens unavailable:', err)
      if (!signal.aborted) this.context.onError('Party mode could not be loaded')
    }
  }
}
