/**
 * Keys that change a run in a way no replay records: the score tape holds flippers, plunger and
 * nudges only. Using one on a live run takes the run off the boards.
 */

export interface RunAssistHost {
  /** DEV builds, or `?debug=1`. */
  isDebugHUDAvailable(): boolean
  readonly stateManager: { isPlaying(): boolean }
  /** The current run is submitted with `ranked: false`, and the player is told why. */
  disqualifyRun(notice: string): void
}

export const DEV_KEY_NOTICE = 'A developer key was used: this run is not ranked'
export const RESET_BALL_NOTICE = 'Ball reset by hand: this run is not ranked'
export const MID_RUN_SWITCH_NOTICE = 'Switched mode mid-run: this run is not ranked'

/** A developer cheat (`J`, `G`, `[`, `]`): nothing at all outside DEV / `?debug=1`. */
export function runDevCheat(host: RunAssistHost, cheat: () => void): void {
  if (!host.isDebugHUDAvailable() || !host.stateManager.isPlaying()) return
  host.disqualifyRun(DEV_KEY_NOTICE)
  cheat()
}

/** `R`: puts the ball back on the plunger, which can save a draining one. */
export function runBallReset(host: RunAssistHost, reset: () => void): void {
  if (host.stateManager.isPlaying()) host.disqualifyRun(RESET_BALL_NOTICE)
  reset()
}

/** A player feature that moves a live run to another table (`H`, the stage map). */
export function runMidRunSwitch(host: RunAssistHost, change: () => void): void {
  if (host.stateManager.isPlaying()) host.disqualifyRun(MID_RUN_SWITCH_NOTICE)
  change()
}
