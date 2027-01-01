/**
 * What is printed on a key or button. Layout-dependent keys come from the browser's layout map
 * (Chromium only). Without one they are named as on a US keyboard, and `isKeyPosition` says so: on
 * AZERTY the key called "A" there prints Q.
 */

const NAMED: Readonly<Record<string, string>> = {
  ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓',
  Space: 'Space', Enter: 'Enter', NumpadEnter: 'Enter', Escape: 'Esc', Backspace: 'Backspace',
  ShiftLeft: 'Left Shift', ShiftRight: 'Right Shift', ControlLeft: 'Left Ctrl', ControlRight: 'Right Ctrl',
  AltLeft: 'Left Alt', AltRight: 'Right Alt', MetaLeft: 'Left Meta', MetaRight: 'Right Meta',
  NumpadAdd: 'Num +', NumpadSubtract: 'Num -', NumpadMultiply: 'Num *', NumpadDivide: 'Num /', NumpadDecimal: 'Num .',
}

/** US names of the punctuation keys; letters follow from their code. */
const US_SYMBOLS: Readonly<Record<string, string>> = {
  Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\', IntlBackslash: '\\',
  Semicolon: ';', Quote: "'", Backquote: '`', Comma: ',', Period: '.', Slash: '/',
}

const PAD_NAMES = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'Back', 'Start', 'L3', 'R3', 'D-pad ↑', 'D-pad ↓', 'D-pad ←', 'D-pad →']

export type LayoutMap = Pick<ReadonlyMap<string, string>, 'get'>

function usName(code: string): string | null {
  return /^Key([A-Z])$/.exec(code)?.[1] ?? US_SYMBOLS[code] ?? null
}

/** True when `keyLabel` can only name the key's position, not what this keyboard prints on it. */
export function isKeyPosition(code: string, layout: LayoutMap | null = null): boolean {
  return usName(code) !== null && !layout?.get(code)
}

export function keyLabel(code: string, layout: LayoutMap | null = null): string {
  const named = NAMED[code]
  if (named) return named
  const printed = layout?.get(code)
  if (printed) return printed.toUpperCase()
  // The digit row and keypad are numbered alike on every layout.
  const digit = /^(Digit|Numpad)(\d)$/.exec(code)
  if (digit) return digit[1] === 'Digit' ? digit[2]! : `Num ${digit[2]!}`
  // Anything else reads as its code, in words: "PageUp" → "Page Up".
  return usName(code) ?? code.replace(/([a-z])([A-Z])/g, '$1 $2')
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
