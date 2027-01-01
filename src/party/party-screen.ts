/**
 * The party dialog: setup, hand-over with the standings, the winner, and "leave?". One modal whose
 * content is replaced per view. Works by keyboard, pointer, touch and gamepad alone; player names
 * are only ever set as text.
 */

import type { FrameSystem } from '../core/frame-scheduler'
import type { TimerScope } from '../core/timers'
import { focusStops, PadNavigator } from '../controls/pad-nav'
import { MAX_NAME_LENGTH, MAX_PLAYERS, MIN_PLAYERS, type PartyStanding } from './party-match'

/** How long a new view ignores input: a flipper or plunger may still be held. */
const PARTY_ARM_MS = 800

const ACTIVATE = new Set(['Enter', 'NumpadEnter', 'Space'])
const ARROWS: Readonly<Record<string, 1 | -1>> = { ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1 }

export interface PartyScreenHost {
  readonly signal: AbortSignal
  readonly timers: TimerScope
  readonly frames: { register(system: FrameSystem, options: { signal: AbortSignal }): unknown }
}

interface PartyButton {
  id: string
  label: string
  primary?: boolean
  onPress: () => void
}

export interface PartyView {
  title: string
  note?: string
  /** "48,200 to beat". */
  target?: string
  standings?: readonly PartyStanding[]
  buttons: readonly PartyButton[]
  /** Escape / gamepad B. */
  onBack: () => void
  /** Hold every button for `PARTY_ARM_MS`. */
  armed?: boolean
  /** The backbox is calling this view out: sit below it. */
  backbox?: boolean
}

export function formatScore(score: number): string {
  return score.toLocaleString('en-US')
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag)
  if (className) el.className = className
  if (text) el.textContent = text
  return el
}

function standingsTable(standings: readonly PartyStanding[]): HTMLTableElement {
  const table = element('table', 'party-standings')
  const head = element('tr')
  for (const [text, className] of [['Place', ''], ['Player', ''], ['Score', 'party-score']] as const) {
    const th = element('th', className, text)
    th.scope = 'col'
    head.append(th)
  }
  const thead = element('thead')
  thead.append(head)
  const tbody = element('tbody')
  for (const row of standings) {
    const tr = element('tr')
    tr.append(
      element('td', '', row.rank === null ? '–' : String(row.rank)),
      element('td', 'party-name', row.name),
      element('td', 'party-score', row.score === null ? 'to play' : formatScore(row.score)),
    )
    tbody.append(tr)
  }
  table.append(element('caption', '', 'Standings'), thead, tbody)
  return table
}

export class PartyScreen {
  private container: HTMLElement | null = null
  private panel: HTMLElement | null = null
  private scope: AbortController | null = null
  private returnFocus: HTMLElement | null = null
  private onBack: () => void = () => {}
  private ready = true
  private armTimer = 0
  private readonly nav = new PadNavigator()

  constructor(private readonly host: PartyScreenHost) {
    host.signal.addEventListener('abort', () => this.close(), { once: true })
  }

  isOpen(): boolean {
    return this.container !== null
  }

  show(view: PartyView): void {
    const buttons = view.buttons.map((spec) => {
      const button = element('button', spec.primary ? 'party-primary' : '', spec.label)
      button.type = 'button'
      button.dataset.id = spec.id
      button.addEventListener('click', () => spec.onPress())
      return button
    })
    const content: HTMLElement[] = [element('h2', 'party-title', view.title)]
    if (view.target) content.push(element('p', 'party-target', view.target))
    if (view.note) content.push(element('p', 'party-note', view.note))
    if (view.standings) content.push(standingsTable(view.standings))
    this.fill([...content, ...buttons], view.onBack, view.armed ?? false, view.buttons.find((b) => b.primary)?.id)
    this.container!.classList.toggle('party-low', view.backbox ?? false)
  }

  /** Names and the number of players. */
  showSetup(onStart: (names: string[]) => void, onCancel: () => void): void {
    const title = element('h2', 'party-title', 'Party match')
    const note = element('p', 'party-note',
      'Pass one device around. Everyone plays one game on the same table with the same luck. Scores are not ranked or saved.')

    const form = element('form')
    form.style.cssText = 'display:flex;flex-direction:column;gap:10px;margin:0'
    const countLabel = element('label', 'party-field', 'Players')
    const count = element('select')
    count.id = 'party-count'
    for (let n = MIN_PLAYERS; n <= MAX_PLAYERS; n++) count.append(new Option(String(n), String(n)))
    countLabel.append(count)
    form.append(countLabel)

    const inputs = Array.from({ length: MAX_PLAYERS }, (_, seat) => {
      const label = element('label', 'party-field', `Player ${seat + 1} name`)
      const input = element('input')
      input.type = 'text'
      input.name = `player-${seat + 1}`
      input.maxLength = MAX_NAME_LENGTH
      input.placeholder = `Player ${seat + 1}`
      input.autocomplete = 'off'
      input.spellcheck = false
      input.enterKeyHint = 'go'
      label.hidden = seat >= MIN_PLAYERS
      label.append(input)
      form.append(label)
      return input
    })
    count.addEventListener('change', () => {
      inputs.forEach((input, seat) => { input.parentElement!.hidden = seat >= Number(count.value) })
    })

    const start = element('button', 'party-primary', 'Start match')
    start.type = 'submit'
    start.dataset.id = 'start'
    const cancel = element('button', '', 'Cancel')
    cancel.type = 'button'
    cancel.dataset.id = 'cancel'
    cancel.addEventListener('click', onCancel)
    form.append(start, cancel)
    form.addEventListener('submit', (event) => {
      event.preventDefault()
      onStart(inputs.slice(0, Number(count.value)).map((input) => input.value))
    })

    // A pad cannot type, so it starts on "Start match": the default names are enough.
    this.fill([title, note, form], onCancel, false, 'start')
  }

  close(): void {
    if (!this.container) return
    this.host.timers.clearTimeout(this.armTimer)
    this.scope?.abort()
    this.scope = null
    this.container.remove()
    this.container = null
    this.panel = null
    if (this.returnFocus?.isConnected) this.returnFocus.focus({ preventScroll: true })
    this.returnFocus = null
  }

  private mount(): HTMLElement {
    if (this.panel) return this.panel
    const scope = new AbortController()
    this.scope = scope
    this.returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const container = element('div', 'party-screen')
    container.id = 'party-screen'
    container.setAttribute('role', 'dialog')
    container.setAttribute('aria-modal', 'true')
    container.setAttribute('aria-labelledby', 'party-title')
    const panel = element('div', 'party-panel')
    container.append(panel)
    this.container = container
    this.panel = panel
    ;(document.getElementById('game-cabinet') ?? document.body).appendChild(container)
    // Modal: the game's keys must not see a key meant for this screen. Key releases still pass,
    // so a flipper let go here is let go in the game.
    document.addEventListener('keydown', (event) => this.onKeyDown(event), { signal: scope.signal, capture: true })
    this.host.frames.register({ phase: 'input', name: 'party-screen', update: () => this.pollGamepad() }, { signal: scope.signal })
    return panel
  }

  private fill(content: HTMLElement[], onBack: () => void, armed: boolean, focusId: string | undefined): void {
    const panel = this.mount()
    this.host.timers.clearTimeout(this.armTimer)
    this.onBack = onBack
    content[0]!.id = 'party-title'
    panel.replaceChildren(...content)
    // Buttons already down when the view appears are recorded, never acted on.
    this.nav.reset()
    const arm = () => {
      this.ready = true
      for (const button of panel.querySelectorAll('button')) button.disabled = false
      panel.querySelector<HTMLElement>(`[data-id="${focusId}"]`)?.focus({ preventScroll: true })
    }
    if (!armed) {
      arm()
      return
    }
    this.ready = false
    for (const button of panel.querySelectorAll('button')) button.disabled = true
    // Focus stays in the dialog while its buttons are held.
    panel.tabIndex = -1
    panel.focus({ preventScroll: true })
    this.armTimer = this.host.timers.setTimeout(arm, PARTY_ARM_MS)
  }

  private onKeyDown(event: KeyboardEvent): void {
    event.stopPropagation()
    // A held key repeats Enter clicks; only a fresh press counts, and only once the view is armed.
    if (ACTIVATE.has(event.code) && (event.repeat || !this.ready)) {
      event.preventDefault()
      return
    }
    if (event.code === 'Escape') {
      event.preventDefault()
      if (this.ready && !event.repeat) this.onBack()
      return
    }
    const stops = this.panel ? focusStops(this.panel) : []
    const at = stops.findIndex((el) => el === document.activeElement)
    const focused = document.activeElement
    let step: number | undefined = ARROWS[event.code]
    // The select and the name fields keep their own arrows (a text field keeps left / right).
    if (focused instanceof HTMLSelectElement) step = undefined
    if (focused instanceof HTMLInputElement && (event.code === 'ArrowLeft' || event.code === 'ArrowRight')) step = undefined
    if (event.code === 'Tab') step = event.shiftKey ? -1 : 1
    if (step === undefined) return
    event.preventDefault()
    stops[at < 0 ? 0 : (at + step + stops.length) % stops.length]?.focus()
  }

  private pollGamepad(): void {
    if (!this.panel) return
    if (!this.ready) {
      this.nav.reset()
      return
    }
    this.nav.poll({ container: this.panel, onBack: () => this.onBack() })
  }
}
