/** The key hints on the start screen and under the cabinet, built from the live bindings. */

import type { Action, ActionMap } from './actions'
import { keyLabel, type LayoutMap } from './key-labels'

export interface ControlsHint {
  flip: string
  launch: string
  bar: string
}

export function buildControlsHint(keys: ActionMap, layout: LayoutMap | null): ControlsHint {
  const labels = (action: Action): string[] => [...new Set(keys[action].map((code) => keyLabel(code, layout)))]
  const list = (action: Action): string => labels(action).join('/') || '—'
  // Flippers read as left / right pairs: "1 / 0, ← / →".
  const left = labels('flipperLeft')
  const right = labels('flipperRight')
  const pairs = Array.from({ length: Math.max(left.length, right.length) }, (_, i) => [left[i] ?? '—', right[i] ?? '—'] as const)
  const flippers = (join: string): string => pairs.map(([l, r]) => `${l}${join}${r}`).join(', ') || '—'
  // Commas: one of the default nudge keys is "/" itself.
  const nudge = [...labels('nudgeUp'), ...labels('nudgeLeft'), ...labels('nudgeRight')].join(', ') || '—'
  const bar = [
    `${flippers('/')}: Flippers`,
    `${list('plunge')}: Launch`,
    `${nudge}: Nudge`,
    `${labels('pause')[0] ?? 'Esc'}: Pause`,
    `${list('reset')}: Reset`,
    `${list('campaign')}: Campaign`,
  ]
  // A key bound to an action is no longer the stage map's shortcut.
  if (!Object.values(keys).some((codes) => codes.includes('KeyL'))) bar.push('L: Stage Map')
  return {
    flip: `${flippers(' / ')} to Flip`,
    launch: `${labels('plunge').join(' or ') || '—'} to Launch`,
    bar: `Controls — ${bar.join('  |  ')}`,
  }
}

export function renderControlsHint(hint: ControlsHint): void {
  const set = (id: string, text: string): void => {
    const el = document.getElementById(id)
    if (el) el.textContent = text
  }
  set('hint-flip', hint.flip)
  set('hint-launch', hint.launch)
  set('controls-hint', hint.bar)
}
