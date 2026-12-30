import { GameState } from './types'
import type { PendingInputFrame } from './types'
import { NUDGE_VECTORS, type Action } from '../controls/actions'

const FLIPPERS = ['flipperLeft', 'flipperRight'] as const
const NUDGES = ['nudgeLeft', 'nudgeRight', 'nudgeUp'] as const

/** Everything handleKeyDown/handleKeyUp need from InputHandler, kept narrow on purpose. */
export interface KeyboardInputHost {
  isReady(): boolean
  getState(): GameState
  getTiltActive(): boolean
  getAdventureActive(): boolean
  queueInput<T extends keyof PendingInputFrame>(type: T, value: PendingInputFrame[T]): void
  onPause(): void
  onReset(): void
  onStart(): void
  onAdventureToggle(): void
  onTrackNext?(): void
  onTrackPrev?(): void
  onJackpotTrigger?(): void
  /** The actions the player's bindings give this `KeyboardEvent.code`. */
  actionsFor(code: string): readonly Action[]
  holdKey(action: Action, code: string): void
  /** `held`: this key was down for the action; `free`: no other key of the action still is. */
  releaseKey(action: Action, code: string): { held: boolean; free: boolean }
  armMenuPlungerHold(): void
  disarmMenuPlungerHold(): void
  isMenuPlungerHoldPending(): boolean
  isPlungerHeld(): boolean
  startPlungerCharge(): void
  releasePlungerCharge(): number
  cancelPlungerCharge(): void
}

/** A focused button, select or field of the menu that has its own action: any but Start. */
function isMenuControl(target: EventTarget | null, code: string): boolean {
  if (typeof Element === 'undefined' || !(target instanceof Element)) return false
  const control = target.closest('button, select, input, textarea, a[href]')
  if (control === null || control.id === 'start-btn') return false
  // A button or link only takes Enter / Space: another key bound to the plunger still launches.
  return !control.matches('button, a[href]') || code === 'Enter' || code === 'NumpadEnter' || code === 'Space'
}

export function handleKeyDown(host: KeyboardInputHost, event: KeyboardEvent): void {
  // console.log('Key down:', event.code, event.key, host.getState())
  if (!host.isReady()) return
  const actions = host.actionsFor(event.code)

  if (actions.includes('pause')) {
    event.preventDefault()
    host.onPause()
    return
  }

  if (actions.includes('reset') && host.getState() === GameState.PLAYING) {
    host.onReset()
    return
  }

  if (actions.includes('plunge') && host.getState() === GameState.MENU) {
    // Enter / Space on another menu control is that control's click (or opens its list), not a launch.
    if (isMenuControl(event.target, event.code)) return
    event.preventDefault()
    host.armMenuPlungerHold()
    host.onStart()
    return
  }

  if (host.getState() !== GameState.PLAYING) return
  const adventureActive = host.getAdventureActive()
  if (adventureActive) {
    host.cancelPlungerCharge()
  }

  if (!adventureActive) {
    for (const flipper of FLIPPERS) {
      if (!actions.includes(flipper) || host.getTiltActive()) continue
      event.preventDefault()
      host.holdKey(flipper, event.code)
      host.queueInput(flipper, true)
    }

    if (actions.includes('plunge')) {
      // Start plunger charge on key down
      event.preventDefault()
      host.holdKey('plunge', event.code)
      if (!host.isPlungerHeld()) {
        host.startPlungerCharge()
      }
    }
  }

  for (const nudge of NUDGES) {
    if (!actions.includes(nudge)) continue
    event.preventDefault()
    host.queueInput('nudge', { ...NUDGE_VECTORS[nudge] })
  }

  if (actions.includes('campaign')) {
    host.onAdventureToggle()
  }

  // Developer keys (the game gates them): a key the player bound belongs to the player.
  if (actions.length > 0) return

  if (event.code === 'BracketRight' && host.onTrackNext) {
    host.onTrackNext()
  }

  if (event.code === 'BracketLeft' && host.onTrackPrev) {
    host.onTrackPrev()
  }

  if (event.code === 'KeyJ' && host.onJackpotTrigger) {
    host.onJackpotTrigger()
  }
}

export function handleKeyUp(host: KeyboardInputHost, event: KeyboardEvent): void {
  if (!host.isReady()) return
  const actions = host.actionsFor(event.code)
  // Track releases in every state, or a key let go while paused would count as held for ever.
  const released = actions.map((action) => ({ action, ...host.releaseKey(action, event.code) }))

  if (actions.includes('plunge') && host.isMenuPlungerHoldPending()) {
    host.disarmMenuPlungerHold()
  }

  const playing = host.getState() === GameState.PLAYING
  const adventureActive = host.getAdventureActive()
  if (playing && adventureActive) {
    host.cancelPlungerCharge()
  }
  if (adventureActive) return

  for (const { action, held, free } of released) {
    if (!free) continue
    if ((action === 'flipperLeft' || action === 'flipperRight') && (playing || held)) {
      host.queueInput(action, false)
    }
    if (action === 'plunge' && playing && host.isPlungerHeld()) {
      // Release plunger on key up
      host.queueInput('plungerCharge', host.releasePlungerCharge())
    }
  }
}
