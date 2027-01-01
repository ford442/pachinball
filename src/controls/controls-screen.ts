/**
 * The rebind screen: press a key or button to bind it, up to four per action, with conflict
 * warnings and a reset. Usable by keyboard, pointer, touch and gamepad. Changes apply at once.
 * Loaded on first open (`controls-menu.ts`).
 */

import type { FrameSystem } from '../core/frame-scheduler'
import { PROFILE_LIMITS } from '../schemas/profile-core'
import {
  ACTIONS,
  ACTION_LABELS,
  FIXED_PAUSE_KEY,
  isReservedKey,
  isReservedPadButton,
  type Action,
  type Bindings,
  type Device,
} from './actions'
import { loadBindings, resetBindings, saveBinding } from './bindings'
import { controlsScreenStyles } from './controls-screen-styles'
import { isKeyPosition, keyLabel, loadLayoutMap, padLabel, type LayoutMap } from './key-labels'
import { firstPad, focusStops, PadNavigator } from './pad-nav'

export interface ControlsScreenHost {
  /** The owning Game's signal; aborting it closes the screen. */
  readonly signal: AbortSignal
  /** Gamepad polling runs in the frame scheduler's `input` phase while the screen is open. */
  readonly frames: { register(system: FrameSystem, options: { signal: AbortSignal }): unknown }
}

/** Fixed shortcuts a binding takes over. */
const SHORTCUTS: Readonly<Record<string, string>> = {
  KeyB: 'the leaderboard', KeyC: 'the follow camera', KeyL: 'the stage map', KeyM: 'the map cycle',
  KeyT: 'the screen-filter cycle', KeyV: 'the cabinet cycle',
  Digit2: 'map 1', Digit3: 'map 2', Digit4: 'map 3', Digit5: 'map 4', Digit6: 'map 5', Digit7: 'map 6', Digit8: 'map 7', Digit9: 'map 8',
}

const DEVICE_NAMES: Readonly<Record<Device, string>> = { keys: 'Keyboard', pad: 'Gamepad' }

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = ''): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag)
  el.className = className
  el.textContent = text
  return el
}

function button(id: string, text: string, label: string): HTMLButtonElement {
  const el = element('button', 'controls-button', text)
  el.type = 'button'
  el.dataset.id = id
  el.setAttribute('aria-label', label)
  return el
}

export class ControlsScreen {
  private container: HTMLElement | null = null
  private scope: AbortController | null = null
  private returnFocus: HTMLElement | null = null
  private layout: LayoutMap | null = null
  private readonly nav = new PadNavigator()
  /** The binding being captured, and the pad buttons down on the last poll. */
  private capture: { device: Device; action: Action; held: Set<number> | null } | null = null

  constructor(private readonly host: ControlsScreenHost) {
    host.signal.addEventListener('abort', () => this.hide(), { once: true })
  }

  isShowing(): boolean {
    return this.container !== null
  }

  show(): void {
    if (this.container || this.host.signal.aborted) return
    const scope = new AbortController()
    this.scope = scope
    this.nav.reset()
    this.returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null

    const container = element('div', 'controls-screen')
    container.id = 'controls-screen'
    container.setAttribute('role', 'dialog')
    container.setAttribute('aria-modal', 'true')
    container.setAttribute('aria-labelledby', 'controls-title')
    const style = document.createElement('style')
    style.textContent = controlsScreenStyles()

    const panel = element('div', 'controls-panel')
    const header = element('div', 'controls-header')
    const title = element('h2', 'controls-title', 'Controls')
    title.id = 'controls-title'
    header.append(title, button('close', '×', 'Close controls'))
    const status = element('p', 'controls-status')
    status.setAttribute('role', 'status')
    const list = element('ul', 'controls-list')
    const footer = element('div', 'controls-footer')
    footer.append(button('reset', 'Reset to defaults', 'Reset to defaults'), button('done', 'Done', 'Done'))
    const positions = element('p', 'controls-positions',
      'Underlined keys are positions, named as on a US keyboard: this browser does not report your layout.')
    panel.append(header, status, positions, list, footer)
    container.append(style, panel)
    this.container = container
    ;(document.getElementById('game-cabinet') ?? document.body).appendChild(container)
    this.render()

    container.addEventListener('click', (event) => this.onClick(event), { signal: scope.signal })
    // Modal: the game's keys must not see a key meant for this screen.
    document.addEventListener('keydown', (event) => this.onKeyDown(event), { signal: scope.signal, capture: true })
    this.host.frames.register({ phase: 'input', name: 'controls-screen', update: () => this.pollGamepad() }, { signal: scope.signal })
    focusStops(container)[0]?.focus({ preventScroll: true })

    void loadLayoutMap().then((layout) => {
      if (scope.signal.aborted || !layout) return
      this.layout = layout
      this.render()
    })
  }

  hide(): void {
    if (!this.container) return
    this.capture = null
    this.scope?.abort()
    this.scope = null
    this.container.remove()
    this.container = null
    if (this.returnFocus?.isConnected) this.returnFocus.focus({ preventScroll: true })
    this.returnFocus = null
  }

  // ---------------------------------------------------------------- rendering

  private label(device: Device, code: string): string {
    return device === 'keys' ? keyLabel(code, this.layout) : padLabel(code)
  }

  private warnings(bindings: Bindings, action: Action): string[] {
    const out: string[] = []
    for (const device of ['keys', 'pad'] as const) {
      for (const code of bindings[device][action]) {
        const others = ACTIONS.filter((other) => other !== action && bindings[device][other].includes(code))
        if (others.length > 0) out.push(`${this.label(device, code)} is also ${others.map((o) => ACTION_LABELS[o]).join(', ')}.`)
        const shortcut = device === 'keys' ? SHORTCUTS[code] : undefined
        if (shortcut) out.push(`${this.label(device, code)} no longer opens ${shortcut}.`)
      }
      if (bindings[device][action].length === 0 && action !== 'reset' && action !== 'campaign') {
        out.push(`No ${DEVICE_NAMES[device].toLowerCase()} control.`)
      }
    }
    return out
  }

  /** Rebuild the rows, keeping focus on the control with the same id. */
  private render(): void {
    const list = this.container?.querySelector('.controls-list')
    if (!list) return
    const active = document.activeElement
    const focusedId = active instanceof HTMLElement && list.contains(active) ? active.dataset.id : undefined
    const bindings = loadBindings()

    list.replaceChildren(...ACTIONS.map((action) => {
      const name = ACTION_LABELS[action]
      const row = element('li', 'controls-row')
      row.dataset.action = action
      row.append(element('span', 'controls-action', name))
      for (const device of ['keys', 'pad'] as const) {
        const codes = bindings[device][action]
        const group = element('div', 'controls-group')
        group.setAttribute('role', 'group')
        group.setAttribute('aria-label', `${name}, ${DEVICE_NAMES[device]}`)
        group.append(element('span', 'controls-group-name', DEVICE_NAMES[device]))
        for (const code of codes) {
          const fixed = device === 'keys' && code === FIXED_PAUSE_KEY
          const text = this.label(device, code)
          // Without a layout map a letter or symbol names a key's place, not what is printed on it.
          const position = device === 'keys' && isKeyPosition(code, this.layout)
          const spoken = position ? `${text} key position` : text
          const chip = button(`remove:${device}:${action}:${code}`, fixed ? text : `${text} ×`,
            fixed ? `${spoken} always pauses` : `${spoken}, remove ${device === 'pad' ? 'gamepad button ' : ''}from ${name}`)
          if (position) {
            chip.classList.add('controls-position')
            chip.title = 'Key position, named as on a US keyboard'
          }
          chip.disabled = fixed
          group.append(chip)
        }
        const capturing = this.capture?.device === device && this.capture.action === action
        const thing = device === 'keys' ? 'key' : 'button'
        const add = button(`add:${device}:${action}`, capturing ? 'Press…' : '+ Add',
          capturing ? `Press a ${thing} for ${name}` : `Add a ${thing} for ${name}`)
        add.disabled = codes.length >= PROFILE_LIMITS.keysPerAction
        group.append(add)
        row.append(group)
      }
      const warnings = this.warnings(bindings, action)
      if (warnings.length > 0) row.append(element('p', 'controls-warning', warnings.join(' ')))
      return row
    }))

    const note = this.container!.querySelector<HTMLElement>('.controls-positions')
    if (note) note.hidden = list.querySelector('.controls-position') === null

    if (focusedId) {
      const stops = focusStops(this.container!)
      const [, device, action] = focusedId.split(':')
      // A removed chip is gone: fall back to that group's Add button, or, when that is disabled
      // (the group is full), to its last chip.
      const next = stops.find((el) => el.dataset.id === focusedId) ?? stops.find((el) => el.dataset.id === `add:${device}:${action}`) ??
        stops.filter((el) => el.dataset.id?.startsWith(`remove:${device}:${action}:`)).at(-1)
      next?.focus({ preventScroll: true })
    }
  }

  private say(message: string): void {
    const status = this.container?.querySelector('.controls-status')
    if (status) status.textContent = message
  }

  // ---------------------------------------------------------------- actions

  private onClick(event: MouseEvent): void {
    const target = event.target
    if (!(target instanceof HTMLElement)) return
    const id = target.closest('button')?.dataset.id
    if (!id) {
      if (target === this.container) this.hide()
      return
    }
    if (id === 'close' || id === 'done') {
      this.hide()
      return
    }
    if (id === 'reset') {
      this.stopCapture()
      resetBindings()
      this.render()
      this.say('Controls reset to the defaults.')
      return
    }
    const [verb, device, action, code] = id.split(':') as [string, Device, Action, string?]
    if (verb === 'add') {
      this.capture = { device, action, held: null }
      this.render()
      this.say(device === 'keys'
        ? `Press a key for ${ACTION_LABELS[action]}. Esc cancels.`
        : `Press a gamepad button for ${ACTION_LABELS[action]}. Back or Esc cancels.`)
      return
    }
    if (verb === 'remove' && code) {
      this.stopCapture()
      saveBinding(device, action, loadBindings()[device][action].filter((c) => c !== code))
      this.render()
      this.say(`${this.label(device, code)} removed from ${ACTION_LABELS[action]}.`)
    }
  }

  private stopCapture(message = ''): void {
    if (!this.capture) return
    this.capture = null
    this.nav.reset()
    this.render()
    this.say(message)
  }

  private bind(code: string): void {
    const capture = this.capture
    if (!capture) return
    const { device, action } = capture
    const name = ACTION_LABELS[action]
    const text = this.label(device, code)
    const codes = loadBindings()[device][action]
    if (codes.includes(code)) {
      this.stopCapture(`${text} already controls ${name}.`)
      return
    }
    saveBinding(device, action, [...codes, code])
    this.stopCapture(`${text} added to ${name}.`)
  }

  private onKeyDown(event: KeyboardEvent): void {
    event.stopPropagation()
    if (this.capture) {
      if (event.code === 'Tab') {
        this.stopCapture()
      } else {
        event.preventDefault()
        if (event.repeat) return
        if (event.code === FIXED_PAUSE_KEY) this.stopCapture('Cancelled.')
        else if (this.capture.device === 'keys') {
          if (isReservedKey(event.code, this.capture.action)) {
            this.say(`${this.label('keys', event.code)} cannot be bound. Press another key, or Esc.`)
          }
          else this.bind(event.code)
        }
        return
      }
    }
    if (event.code === FIXED_PAUSE_KEY) {
      event.preventDefault()
      this.hide()
      return
    }
    const stops = this.container ? focusStops(this.container) : []
    const at = stops.findIndex((el) => el === document.activeElement)
    const step = { ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1 }[event.code]
    // Arrows walk the controls; Tab does too and stays inside the dialog.
    const tab = event.code === 'Tab'
    if (step === undefined && !tab) return
    const direction = step ?? (event.shiftKey ? -1 : 1)
    event.preventDefault()
    stops[at < 0 ? 0 : (at + direction + stops.length) % stops.length]?.focus()
  }

  private pollGamepad(): void {
    const container = this.container
    if (!container) return
    if (!this.capture) {
      this.nav.poll({ container, onBack: () => this.hide() })
      return
    }
    const pad = firstPad()
    if (!pad) return
    const down = new Set(pad.buttons.flatMap((b, i) => (b.pressed ? [i] : [])))
    const before = this.capture.held
    this.capture.held = down
    // The press that asked for the capture is still down on the first poll.
    if (!before) return
    const index = [...down].find((i) => !before.has(i))
    if (index === undefined) return
    const code = `Pad${index}`
    if (code === 'Pad8') this.stopCapture('Cancelled.')
    else if (this.capture.device === 'pad' && !isReservedPadButton(code)) this.bind(code)
  }
}
