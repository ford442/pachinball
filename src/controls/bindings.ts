/**
 * The player's bindings: the defaults overridden by the profile's `keyBindings` (keys under the
 * action's name, gamepad buttons under `<action>Pad`). Only actions the player changed are stored,
 * so a default added later still reaches the rest.
 */

import { PROFILE_LIMITS } from '../schemas/profile-core'
import { profileStore, type ProfileStore } from '../profile/profile-store'
import {
  ACTIONS,
  DEFAULT_BINDINGS,
  FIXED_PAUSE_KEY,
  isReservedKey,
  isReservedPadButton,
  type Action,
  type ActionMap,
  type Bindings,
  type Device,
} from './actions'

/** Dispatched on `window` when the bindings change. */
export const BINDINGS_CHANGED = 'pachinball:bindings'

const storedName = (device: Device, action: Action): string => (device === 'pad' ? `${action}Pad` : action)

/** What an action is really bound to: reserved and duplicate codes dropped, the fixed key kept. */
function clean(device: Device, action: Action, codes: readonly string[]): string[] {
  const unique = [...new Set(codes)].filter((code) =>
    device === 'pad' ? !isReservedPadButton(code) : !isReservedKey(code, action))
  if (device === 'keys' && action === 'pause') {
    const rest = unique.filter((code) => code !== FIXED_PAUSE_KEY).slice(0, PROFILE_LIMITS.keysPerAction - 1)
    return [...rest, FIXED_PAUSE_KEY]
  }
  return unique.slice(0, PROFILE_LIMITS.keysPerAction)
}

export function resolveBindings(stored: Readonly<Record<string, readonly string[]>> | null): Bindings {
  const map = (device: Device): ActionMap => Object.fromEntries(ACTIONS.map((action) =>
    [action, clean(device, action, stored?.[storedName(device, action)] ?? DEFAULT_BINDINGS[device][action])],
  )) as Record<Action, string[]>
  return { keys: map('keys'), pad: map('pad') }
}

export function loadBindings(store: ProfileStore = profileStore): Bindings {
  return resolveBindings(store.get('keyBindings'))
}

/** Bind `action` on one device to exactly `codes`. */
export function saveBinding(device: Device, action: Action, codes: readonly string[], store: ProfileStore = profileStore): void {
  store.set('keyBindings', { ...store.get('keyBindings'), [storedName(device, action)]: clean(device, action, codes) })
  announce()
}

export function resetBindings(store: ProfileStore = profileStore): void {
  store.remove('keyBindings')
  announce()
}

function announce(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(BINDINGS_CHANGED))
}

const NONE: readonly Action[] = []

/** `code` → the actions it drives. */
export function actionsByCode(map: ActionMap): (code: string) => readonly Action[] {
  const byCode = new Map<string, Action[]>()
  for (const action of ACTIONS) {
    for (const code of map[action]) {
      const actions = byCode.get(code)
      if (actions) actions.push(action)
      else byCode.set(code, [action])
    }
  }
  return (code) => byCode.get(code) ?? NONE
}
