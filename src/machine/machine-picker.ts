/**
 * The machine picker (#658): the shipped machines (`public/machines/index.json`) with their cabinet,
 * poster and the player's best score. Picking one reloads the page on it (`machineHref`): a machine
 * decides the cabinet, the backbox clips and the table, which all exist once per boot.
 *
 * Arrows, Home / End and Enter; d-pad or left stick, A and B; touch. Loaded on first open
 * (`machine-menu.ts`), so neither it nor the machine schema is in the entry chunk.
 */

import { backboxAssetUrl } from '../config/api'
import { assetUrl } from '../core/asset-urls'
import type { FrameSystem } from '../core/frame-scheduler'
import { MachineIndexSchema, type MachineIndexEntry } from '../schemas/machine'
import { parseWith } from '../schemas/schema-kit'
import { machinePickerStyles } from './machine-picker-styles'

export interface MachinePickerHost {
  /** The owning Game's signal; aborting it closes the picker. */
  readonly signal: AbortSignal
  /** Gamepad polling runs in the frame scheduler's `input` phase while the picker is open. */
  readonly frames: { register(system: FrameSystem, options: { signal: AbortSignal }): unknown }
  /** The machine this page plays; null for one that is not in the list (a share link, a file). */
  readonly currentId: string | null
  getBest(machineId: string): number
  /** Open the page on machine `id`. */
  open(machineId: string): void
}

const CABINET_NAMES: Record<MachineIndexEntry['cabinet'], string> = {
  classic: 'Classic cabinet',
  neo: 'Neo cabinet',
  vertical: 'Vertical cabinet',
  wide: 'Wide cabinet',
}

/** Standard mapping: A / Start pick, B closes, the d-pad (or the left stick) moves. */
const PAD = { pick: [0, 9], close: [1], up: 12, down: 13, left: 14, right: 15 } as const
const STICK = 0.6

type Move = 'left' | 'right' | 'up' | 'down' | 'first' | 'last'

const KEY_MOVES: Record<string, Move> = {
  ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down', Home: 'first', End: 'last',
}

async function loadIndex(signal: AbortSignal): Promise<MachineIndexEntry[]> {
  const response = await fetch(assetUrl('machines/index.json'), { credentials: 'same-origin', signal })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const parsed = parseWith(MachineIndexSchema, await response.json())
  if (!parsed.ok) throw new Error(parsed.errors.map((e) => `${e.path}: ${e.message}`).join('; '))
  return parsed.value.machines
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = ''): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag)
  el.className = className
  el.textContent = text
  return el
}

export class MachinePicker {
  private container: HTMLElement | null = null
  /** Per-open listener scope; also aborted by the host signal. */
  private scope: AbortController | null = null
  private returnFocus: HTMLElement | null = null
  /** Pad buttons held on the last poll: a button already down when the picker opens picks nothing. */
  private held: Set<string> | null = null

  constructor(private readonly host: MachinePickerHost) {
    host.signal.addEventListener('abort', () => this.hide(), { once: true })
  }

  isShowing(): boolean {
    return this.container !== null
  }

  /** Open the picker; resolves once the list is in (or its error is shown). */
  async show(): Promise<void> {
    if (this.container || this.host.signal.aborted) return
    const scope = new AbortController()
    this.scope = scope
    this.held = null
    this.returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null

    const container = element('div', 'machine-picker')
    container.id = 'machine-picker'
    container.setAttribute('role', 'dialog')
    container.setAttribute('aria-modal', 'true')
    container.setAttribute('aria-labelledby', 'machine-picker-title')
    const style = document.createElement('style')
    style.textContent = machinePickerStyles()
    const panel = element('div', 'machine-picker-panel')
    const header = element('div', 'machine-picker-header')
    const title = element('h2', 'machine-picker-title', 'Machines')
    title.id = 'machine-picker-title'
    const close = element('button', 'machine-picker-close', '×')
    close.type = 'button'
    close.setAttribute('aria-label', 'Close machine list')
    header.append(title, close)
    const list = element('div', 'machine-picker-list')
    const status = element('p', 'machine-picker-status', 'Loading machines…')
    status.setAttribute('role', 'status')
    panel.append(header, status, list)
    container.append(style, panel)
    this.container = container
    // Above the menu overlay, which shares the cabinet element.
    ;(document.getElementById('game-cabinet') ?? document.body).appendChild(container)

    container.addEventListener('click', (event) => this.onClick(event), { signal: scope.signal })
    // Modal: the menu's own keys (Enter starts a game) must not see a key meant for the list.
    // stopPropagation keeps the default action, so Tab moves and Enter / Space clicks.
    document.addEventListener('keydown', (event) => this.onKeyDown(event), { signal: scope.signal, capture: true })
    this.host.frames.register({ phase: 'input', name: 'machine-picker', update: () => this.pollGamepad() }, { signal: scope.signal })
    close.focus({ preventScroll: true })

    try {
      const machines = await loadIndex(scope.signal)
      if (scope.signal.aborted) return
      list.append(...machines.map((m) => this.card(m)))
      status.remove()
      const current = this.cards().find((c) => c.dataset.machineId === this.host.currentId) ?? this.cards()[0]
      current?.focus()
    } catch (err) {
      if (scope.signal.aborted) return
      console.warn('[machine] list unavailable:', err)
      status.textContent = 'The machine list could not be loaded.'
    }
  }

  hide(): void {
    if (!this.container) return
    this.scope?.abort()
    this.scope = null
    this.container.remove()
    this.container = null
    if (this.returnFocus?.isConnected) this.returnFocus.focus({ preventScroll: true })
    this.returnFocus = null
  }

  private cards(): HTMLButtonElement[] {
    return [...(this.container?.querySelectorAll<HTMLButtonElement>('.machine-card') ?? [])]
  }

  private card(machine: MachineIndexEntry): HTMLButtonElement {
    const current = machine.id === this.host.currentId
    const card = element('button', 'machine-card')
    card.type = 'button'
    card.dataset.machineId = machine.id
    if (current) card.setAttribute('aria-current', 'true')

    const poster = element('img', 'machine-card-poster')
    poster.src = backboxAssetUrl(machine.poster)
    poster.alt = ''
    poster.loading = 'lazy'
    poster.decoding = 'async'
    const best = this.host.getBest(machine.id)
    card.append(
      poster,
      element('span', 'machine-card-name', machine.name),
      element('span', 'machine-card-cabinet', CABINET_NAMES[machine.cabinet]),
      element('span', 'machine-card-best', best > 0 ? `Best ${best.toLocaleString()}` : 'Not played yet'),
    )
    if (current) card.append(element('span', 'machine-card-current', 'On this machine'))
    return card
  }

  private pick(card: HTMLElement): void {
    const id = card.dataset.machineId
    if (!id) return
    this.hide()
    if (id !== this.host.currentId) this.host.open(id)
  }

  private onClick(event: MouseEvent): void {
    const target = event.target
    if (!(target instanceof HTMLElement)) return
    const card = target.closest<HTMLElement>('.machine-card')
    if (card) this.pick(card)
    else if (target === this.container || target.closest('.machine-picker-close')) this.hide()
  }

  private onKeyDown(event: KeyboardEvent): void {
    event.stopPropagation()
    if (event.code === 'Escape') {
      event.preventDefault()
      this.hide()
      return
    }
    if (event.code === 'Tab') {
      this.trapTab(event)
      return
    }
    const move = KEY_MOVES[event.code]
    if (!move) return
    event.preventDefault()
    this.move(move)
  }

  /** Tab stays inside the dialog. */
  private trapTab(event: KeyboardEvent): void {
    const stops = [...(this.container?.querySelectorAll<HTMLElement>('button') ?? [])]
    const edge = event.shiftKey ? stops[0] : stops[stops.length - 1]
    const inside = this.container?.contains(document.activeElement) ?? false
    if (inside && document.activeElement !== edge) return
    event.preventDefault()
    ;(event.shiftKey ? stops[stops.length - 1] : stops[0])?.focus()
  }

  private move(move: Move): void {
    const cards = this.cards()
    if (cards.length === 0) return
    const at = cards.findIndex((c) => c === document.activeElement)
    const firstTop = cards[0]!.offsetTop
    // The grid's column count is whatever the stylesheet fitted: the cards sharing the first row.
    const columns = Math.max(1, cards.filter((c) => c.offsetTop === firstTop).length)
    const step = { left: -1, right: 1, up: -columns, down: columns, first: -cards.length, last: cards.length }[move]
    const last = cards.length - 1
    let next = at < 0 ? 0 : at + step
    if (move === 'first' || move === 'last') next = Math.min(Math.max(next, 0), last)
    // Down from the row above a short last row lands on its last card; other moves off the grid stay.
    else if (move === 'down' && next > last && Math.floor(at / columns) < Math.floor(last / columns)) next = last
    const card = cards[next]
    if (!card) return
    card.focus()
    card.scrollIntoView?.({ block: 'nearest' })
  }

  private pollGamepad(): void {
    const pads = typeof navigator.getGamepads === 'function' ? navigator.getGamepads() : []
    const pad = pads.find((p) => p?.connected)
    if (!pad) {
      this.held = null
      return
    }
    const down = (i: number) => pad.buttons[i]?.pressed ?? false
    const x = pad.axes[0] ?? 0
    const y = pad.axes[1] ?? 0
    const now = new Set<string>()
    if (PAD.pick.some(down)) now.add('pick')
    if (PAD.close.some(down)) now.add('close')
    if (down(PAD.up) || y < -STICK) now.add('up')
    if (down(PAD.down) || y > STICK) now.add('down')
    if (down(PAD.left) || x < -STICK) now.add('left')
    if (down(PAD.right) || x > STICK) now.add('right')
    const before = this.held
    this.held = now
    if (!before) return
    const pressed = (name: string) => now.has(name) && !before.has(name)
    if (pressed('close')) {
      this.hide()
    } else if (pressed('pick')) {
      if (document.activeElement instanceof HTMLElement && this.container?.contains(document.activeElement)) document.activeElement.click()
    } else {
      for (const move of ['up', 'down', 'left', 'right'] as const) if (pressed(move)) this.move(move)
    }
  }
}
