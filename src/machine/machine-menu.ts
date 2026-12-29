/**
 * The start screen's machine row (#658): which machine this page plays, its best-score key, and the
 * button that opens the machine picker (a lazy chunk). A small context object the `Game` owns and
 * hands to whoever needs the machine's name or key, instead of more fields on `Game`.
 */

import type { FrameSystem } from '../core/frame-scheduler'
import { profileStore } from '../profile/profile-store'
import { DEFAULT_MACHINE_ID, machineBestKey, machineHref, shippedBestKey } from './machine-link'
import type { MachinePicker } from './machine-picker'

export interface MachineMenuContext {
  readonly signal: AbortSignal
  readonly frames: { register(system: FrameSystem, options: { signal: AbortSignal }): unknown }
  /** The machine the page booted on; null for the default table. */
  readonly machine: { id: string; name: string } | null
  readonly location: Location
  onError(message: string): void
}

export class MachineMenu {
  /** Where this machine's best score is kept in the profile. */
  readonly bestKey: string
  private picker: MachinePicker | null = null

  constructor(private readonly context: MachineMenuContext) {
    this.bestKey = machineBestKey(context.machine, context.location)
  }

  /** Name the machine on the start screen and wire its button. */
  bind(): void {
    const label = document.getElementById('machine-label')
    if (label && this.context.machine) label.textContent = `Machine: ${this.context.machine.name}`
    document.getElementById('machines-btn')?.addEventListener('click', () => { void this.open() }, { signal: this.context.signal })
  }

  /** The picker has the screen: a gamepad's start button must not start a game behind it. */
  isOpen(): boolean {
    return this.picker?.isShowing() ?? false
  }

  async open(): Promise<void> {
    const { signal, frames, machine } = this.context
    try {
      if (!this.picker) {
        const { MachinePicker } = await import('./machine-picker')
        if (signal.aborted) return
        this.picker ??= new MachinePicker({
          signal,
          frames,
          currentId: this.bestKey.startsWith('link:') ? null : machine?.id ?? DEFAULT_MACHINE_ID,
          getBest: (id) => profileStore.getBest(shippedBestKey(id)),
          open: (id) => this.goTo(id),
        })
      }
      await this.picker.show()
    } catch (err) {
      console.warn('[machine] picker unavailable:', err)
      if (!signal.aborted) this.context.onError('The machine list could not be loaded')
    }
  }

  private goTo(id: string): void {
    const { location } = this.context
    const href = machineHref(id, location)
    // From a `#machine=` share link to the default machine only the hash changes, which navigates nowhere.
    if (href === `${location.pathname}${location.search}`) {
      history.replaceState(null, '', href)
      location.reload()
    } else {
      location.assign(href)
    }
  }
}
