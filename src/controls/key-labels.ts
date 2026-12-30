/**
 * What is printed on a key or button. Layout-dependent keys come from the browser's layout map
 * (Chromium only); without one they show their `code`, which at least does not lie on AZERTY.
 */

const NAMED: Readonly<Record<string, string>> = {
  ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓',
  Space: 'Space', Enter: 'Enter', NumpadEnter: 'Enter', Escape: 'Esc', Backspace: 'Backspace',
}

const PAD_NAMES = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'Back', 'Start', 'L3', 'R3', 'D-pad ↑', 'D-pad ↓', 'D-pad ←', 'D-pad →']

export type LayoutMap = Pick<ReadonlyMap<string, string>, 'get'>

export function keyLabel(code: string, layout: LayoutMap | null = null): string {
  const named = NAMED[code]
  if (named) return named
  const printed = layout?.get(code)
  if (printed) return printed.toUpperCase()
  // The digit row and keypad are numbered alike on every layout.
  const digit = /^Digit(\d)$/.exec(code)
  if (digit) return digit[1]!
  return code
}

export function padLabel(code: string): string {
  const index = Number(code.slice(3))
  return PAD_NAMES[index] ?? `Button ${index}`
}

/** The keyboard's layout map, or null where the browser has none (or refuses it, as in a frame). */
export async function loadLayoutMap(): Promise<LayoutMap | null> {
  try {
    return (await navigator.keyboard?.getLayoutMap()) ?? null
  } catch {
    return null
  }
}
