/**
 * The rebindable actions and their defaults. Keyboard entries are `KeyboardEvent.code`s; gamepad
 * entries are `Pad<n>` (standard-mapping button n). The input code reads this map and writes
 * actions; tapes never see a key.
 */

export const ACTIONS = [
  'flipperLeft', 'flipperRight', 'plunge', 'nudgeLeft', 'nudgeRight', 'nudgeUp', 'pause', 'reset', 'campaign',
] as const

export type Action = (typeof ACTIONS)[number]
export type ActionMap = Readonly<Record<Action, readonly string[]>>
export type Device = 'keys' | 'pad'
export type Bindings = Readonly<Record<Device, ActionMap>>

export const ACTION_LABELS: Readonly<Record<Action, string>> = {
  flipperLeft: 'Left flipper',
  flipperRight: 'Right flipper',
  plunge: 'Plunger',
  nudgeLeft: 'Nudge left',
  nudgeRight: 'Nudge right',
  nudgeUp: 'Nudge up',
  pause: 'Pause',
  reset: 'Reset ball',
  campaign: 'Campaign',
}

/** Never Shift: holding it, or five taps, trips Windows Sticky Keys. */
export const DEFAULT_BINDINGS: Bindings = {
  keys: {
    flipperLeft: ['Digit1', 'ArrowLeft', 'KeyA'],
    flipperRight: ['Digit0', 'ArrowRight', 'KeyD'],
    plunge: ['Space', 'Enter', 'NumpadEnter'],
    nudgeLeft: ['KeyZ'],
    nudgeRight: ['Slash'],
    nudgeUp: ['KeyW'],
    pause: ['KeyP', 'Escape'],
    reset: ['KeyR'],
    campaign: ['KeyH'],
  },
  pad: {
    flipperLeft: ['Pad4', 'Pad6', 'Pad0'], // LB, LT, A
    flipperRight: ['Pad5', 'Pad7', 'Pad1'], // RB, RT, B
    plunge: ['Pad2', 'Pad3'], // X, Y
    nudgeLeft: ['Pad14'], // d-pad; the left stick nudges too and is not rebindable
    nudgeRight: ['Pad15'],
    nudgeUp: ['Pad12'],
    pause: ['Pad9'], // Start
    reset: [],
    campaign: [],
  },
}

/** The impulse each nudge action applies (keys and buttons alike). */
export const NUDGE_VECTORS = {
  nudgeLeft: { x: -0.6, y: 0, z: 0.3 },
  nudgeRight: { x: 0.6, y: 0, z: 0.3 },
  nudgeUp: { x: 0, y: 0, z: 0.8 },
} as const

/** Always pauses and cancels, so a player cannot bind themselves out of the menu. */
export const FIXED_PAUSE_KEY = 'Escape'

/**
 * Keys no action may take: keyboard navigation, the browser's own chords, Sticky Keys, and the
 * fixed pause key.
 */
export function isReservedKey(code: string, action: Action): boolean {
  if (code === FIXED_PAUSE_KEY) return action !== 'pause'
  return /^(Tab|Shift|Control|Alt|Meta|OS|ContextMenu|CapsLock|F\d{1,2}$|Unidentified$)/.test(code) || code === ''
}

/** Back / Select (machine list, cancel) and the guide button stay out of the action map. */
export function isReservedPadButton(code: string): boolean {
  return !/^Pad\d{1,2}$/.test(code) || code === 'Pad8' || code === 'Pad16'
}
