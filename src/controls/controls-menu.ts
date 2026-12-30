/**
 * The entry-chunk half of the controls screen: the buttons that open it (lazily), the key hints
 * built from the live bindings, and gamepad navigation of the start, settings, game-over and pause
 * menus. A small context object the `Game` owns, like the machine menu.
 */

import type { FrameSystem } from '../core/frame-scheduler'
import { BINDINGS_CHANGED, loadBindings } from './bindings'
import { buildControlsHint, renderControlsHint } from './controls-hint'
import type { ControlsScreen } from './controls-screen'
import { loadLayoutMap, type LayoutMap } from './key-labels'
import { PadNavigator } from './pad-nav'

export interface ControlsMenuContext {
  readonly signal: AbortSignal
  readonly frames: { register(system: FrameSystem, options: { signal: AbortSignal }): unknown }
  isPaused(): boolean
  isPlaying(): boolean
  /** Another dialog (the machine list) has the pad. */
  isOtherDialogOpen(): boolean
  onError(message: string): void
}

/** Dialogs that run their own input; while one is up the menu behind it does not move. */
const DIALOGS = '[aria-modal="true"], #name-entry-overlay'

function visible(id: string): HTMLElement | null {
  const el = document.getElementById(id)
  return el && !el.classList.contains('hidden') ? el : null
}

export class ControlsMenu {
  private screen: ControlsScreen | null = null
  private layout: LayoutMap | null = null
  private readonly nav = new PadNavigator()

  constructor(private readonly context: ControlsMenuContext) {}

  bind(): void {
    const { signal, frames } = this.context
    document.addEventListener('click', (event) => {
      if (event.target instanceof Element && event.target.closest('[data-open-controls]')) void this.open()
    }, { signal })
    window.addEventListener(BINDINGS_CHANGED, () => this.renderHint(), { signal })
    this.renderHint()
    void loadLayoutMap().then((layout) => {
      if (signal.aborted || !layout) return
      this.layout = layout
      this.renderHint()
    })
    frames.register({ phase: 'input', name: 'pad-menu', update: () => this.pollGamepad() }, { signal })
  }

  /** A dialog or the settings panel has the gamepad: none of it reaches the game. */
  isBlocking(): boolean {
    return (this.screen?.isShowing() ?? false) || this.context.isOtherDialogOpen() || visible('settings-overlay') !== null
  }

  async open(): Promise<void> {
    const { signal, frames } = this.context
    try {
      if (!this.screen) {
        const { ControlsScreen } = await import('./controls-screen')
        if (signal.aborted) return
        this.screen ??= new ControlsScreen({ signal, frames })
      }
      this.screen.show()
    } catch (err) {
      console.warn('[controls] screen unavailable:', err)
      if (!signal.aborted) this.context.onError('The controls screen could not be loaded')
    }
  }

  private renderHint(): void {
    renderControlsHint(buildControlsHint(loadBindings().keys, this.layout))
  }

  /** The menu a pad is looking at, and what B does there. */
  private pollGamepad(): void {
    const settings = visible('settings-overlay')
    const paused = this.context.isPaused()
    const container = settings ?? (paused ? document.getElementById('pause-menu-panel') : this.context.isPlaying() ? null : visible('menu-overlay'))
    if (!container || document.querySelector(DIALOGS)) {
      this.nav.reset()
      return
    }
    this.nav.poll({
      container,
      onBack: () => {
        if (settings) document.getElementById('close-settings')?.click()
        else if (paused) container.querySelector<HTMLElement>('[data-action="resume"]')?.click()
      },
      // On the menu, a plunger button starts the game; A is not also a click on Start.
      skipActivate: (focused) => !settings && !paused && loadBindings().pad.plunge.includes('Pad0') && (!focused || focused.id === 'start-btn'),
    })
  }
}
