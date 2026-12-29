/**
 * Gamepad navigation for DOM menus: the d-pad or left stick moves focus, A activates, B goes back.
 * Left / right change a focused select or slider. Only buttons newly down since the last poll act,
 * so a button held while a menu opens or closes does nothing.
 */

const PAD = { activate: 0, back: 1, up: 12, down: 13, left: 14, right: 15 } as const
const STICK = 0.6
const FOCUSABLE = 'button, select, input, a[href]'

type Press = 'activate' | 'back' | 'up' | 'down' | 'left' | 'right'

export interface PadNavTarget {
  /** Where focus moves. */
  container: HTMLElement
  onBack(): void
  /** True to leave A alone for this element (the game reads that press itself). */
  skipActivate?(element: HTMLElement | null): boolean
}

export function focusStops(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) =>
    !el.hasAttribute('disabled') && !el.closest('.hidden, [hidden]') && !(el instanceof HTMLInputElement && (el.type === 'file' || el.type === 'hidden')))
}

function focus(element: HTMLElement | undefined): void {
  if (!element) return
  // `focusVisible`: the ring shows even when the last interaction was a mouse click.
  element.focus({ focusVisible: true })
  element.scrollIntoView?.({ block: 'nearest' })
}

/** Change a select or slider by one step, as the arrow keys would. */
function adjust(element: Element | null, step: 1 | -1): boolean {
  if (element instanceof HTMLSelectElement) {
    const next = Math.min(Math.max(element.selectedIndex + step, 0), element.options.length - 1)
    if (next !== element.selectedIndex) {
      element.selectedIndex = next
      element.dispatchEvent(new Event('change', { bubbles: true }))
    }
    return true
  }
  if (element instanceof HTMLInputElement && element.type === 'range') {
    if (step > 0) element.stepUp()
    else element.stepDown()
    element.dispatchEvent(new Event('input', { bubbles: true }))
    return true
  }
  return false
}

export function firstPad(): Gamepad | null {
  const pads = typeof navigator !== 'undefined' && typeof navigator.getGamepads === 'function' ? navigator.getGamepads() : []
  return pads.find((pad): pad is Gamepad => !!pad?.connected) ?? null
}

export class PadNavigator {
  private held: Set<Press> | null = null

  /** Forget what was down; the next poll only records. */
  reset(): void {
    this.held = null
  }

  poll(target: PadNavTarget): void {
    const pad = firstPad()
    if (!pad) {
      this.held = null
      return
    }
    const down = (i: number) => pad.buttons[i]?.pressed ?? false
    const x = pad.axes[0] ?? 0
    const y = pad.axes[1] ?? 0
    const now = new Set<Press>()
    if (down(PAD.activate)) now.add('activate')
    if (down(PAD.back)) now.add('back')
    if (down(PAD.up) || y < -STICK) now.add('up')
    if (down(PAD.down) || y > STICK) now.add('down')
    if (down(PAD.left) || x < -STICK) now.add('left')
    if (down(PAD.right) || x > STICK) now.add('right')
    const before = this.held
    this.held = now
    if (!before) return
    const pressed = (name: Press) => now.has(name) && !before.has(name)

    const stops = focusStops(target.container)
    const focused = document.activeElement instanceof HTMLElement && stops.includes(document.activeElement) ? document.activeElement : null
    if (pressed('back')) {
      target.onBack()
      return
    }
    if (pressed('activate')) {
      if (target.skipActivate?.(focused)) return
      ;(focused ?? stops[0])?.click()
      return
    }
    for (const [name, step] of [['left', -1], ['right', 1]] as const) {
      if (pressed(name) && adjust(focused, step)) return
    }
    const step = pressed('up') || pressed('left') ? -1 : pressed('down') || pressed('right') ? 1 : 0
    if (step === 0) return
    const at = focused ? stops.indexOf(focused) : -1
    focus(stops[at < 0 ? 0 : (at + step + stops.length) % stops.length])
  }
}
