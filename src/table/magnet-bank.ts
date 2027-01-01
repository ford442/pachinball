/**
 * A playfield's magnets (#673): which are on, for how long, and how long each ball has been held.
 * Shared by `GameObjects` (which also lights the rings) and the headless replay table, like
 * `TargetBank`, so a hold completes on the same step with or without a renderer.
 *
 * The pull itself is the C++ owner's: each magnet is one fixed body that owns one point-pull force
 * field, and switching the magnet switches that body. Its collision groups are part of the world
 * snapshot, so a world restored in the middle of a hold keeps pulling. What is counted here — a
 * pulse's ticks left, a ball's ticks held — is gameplay state in sim ticks, next to the rules
 * engine's counters and timers; a run starts with everything off and at zero.
 */

import type { PhysicsBody } from '../core/physics-api'
import type { Vec3Like } from '../core/vec3-scalar'

/** A ball within this distance of a magnet's centre is held. A caught ball rests well inside it. */
export const MAGNET_HOLD_RADIUS = 0.6

/** What a machine file may leave out of a magnet: catches a ball at table speed, reports it after ¾ s. */
export const DEFAULT_MAGNET = { radius: 2.5, pull: 40, holdTicks: 45 } as const

export interface MagnetSpec {
  /** What the rules switch it by, and what `magnetCapture` carries as `id`. */
  readonly id: string
  /** Where it pulls to: the centre of a ball resting on it. */
  readonly center: Vec3Like
  /** How many ticks in a row a ball is held before `magnetCapture`. */
  readonly holdTicks: number
}

/** A ball has just been held for its magnet's `holdTicks`. */
export interface MagnetCapture {
  readonly id: string
  readonly ball: PhysicsBody
}

interface Magnet {
  readonly spec: MagnetSpec
  /** Owns the force field: enabled, it pulls. */
  readonly body: PhysicsBody
  /** Ticks left; null: on until switched off; 0: off. */
  ticks: number | null
  /** Ticks in a row each ball has been inside the hold radius. Counting stops past `holdTicks`. */
  readonly held: Map<PhysicsBody, number>
}

export class MagnetBank {
  private magnets: Magnet[] = []
  private tableEnabled = true
  /** Reused every step; the caller reads it before the next one. */
  private readonly captures: MagnetCapture[] = []

  /** `show(i, on)` runs when the i-th magnet added goes on or off (the rendered table lights its ring). */
  constructor(private readonly show?: (index: number, on: boolean) => void) {}

  /** The bodies that own the fields, for the C++ export. */
  bodies(): PhysicsBody[] {
    return this.magnets.map((m) => m.body)
  }

  /** A new magnet is off. */
  add(body: PhysicsBody, spec: MagnetSpec): void {
    body.setEnabled(false)
    this.magnets.push({ spec, body, ticks: 0, held: new Map() })
  }

  clear(): void {
    this.magnets = []
  }

  /**
   * Switch a magnet: null = on until told otherwise, N = on for N ticks, 0 = off. The last word wins:
   * a pulse on a running magnet restarts its clock. An unknown id does nothing.
   */
  set(id: string, ticks: number | null): void {
    const index = this.magnets.findIndex((m) => m.spec.id === id)
    if (index !== -1) this.switchTo(index, ticks)
  }

  isOn(id: string): boolean {
    return this.magnets.some((m) => m.spec.id === id && m.ticks !== 0)
  }

  /**
   * One fixed step, after the engine's: count every ball's hold, then run the pulses down. Returns the
   * holds completed by this step, in the magnets' and then the balls' order; a ball completes again
   * only after it has left the hold radius or the magnet has been off.
   */
  update(balls: readonly PhysicsBody[]): readonly MagnetCapture[] {
    this.captures.length = 0
    for (let i = 0; i < this.magnets.length; i++) {
      const magnet = this.magnets[i]!
      if (magnet.ticks === 0) continue
      if (this.tableEnabled) this.countHolds(magnet, balls)
      if (magnet.ticks !== null && --magnet.ticks === 0) this.switchTo(i, 0)
    }
    return this.captures
  }

  /** A run starts: everything off. */
  reset(): void {
    for (let i = 0; i < this.magnets.length; i++) this.switchTo(i, 0)
  }

  /** The whole table goes on or off (adventure): a magnet pulls on neither track nor table then, its clock runs on. */
  setTableEnabled(enabled: boolean): void {
    this.tableEnabled = enabled
    for (const magnet of this.magnets) {
      magnet.held.clear()
      magnet.body.setEnabled(enabled && magnet.ticks !== 0)
    }
  }

  private countHolds(magnet: Magnet, balls: readonly PhysicsBody[]): void {
    const { center, holdTicks, id } = magnet.spec
    for (const ball of balls) {
      const p = ball.translation()
      const dx = p.x - center.x
      const dy = p.y - center.y
      const dz = p.z - center.z
      // A ball a toy has captured is steered, not pulled: no magnet holds it.
      if (dx * dx + dy * dy + dz * dz > MAGNET_HOLD_RADIUS * MAGNET_HOLD_RADIUS || !ball.isDynamic()) {
        magnet.held.delete(ball)
        continue
      }
      const ticks = (magnet.held.get(ball) ?? 0) + 1
      if (ticks > holdTicks) continue
      magnet.held.set(ball, ticks)
      if (ticks === holdTicks) this.captures.push({ id, ball })
    }
  }

  private switchTo(index: number, ticks: number | null): void {
    const magnet = this.magnets[index]!
    const on = ticks !== 0
    magnet.ticks = ticks
    if (!on) magnet.held.clear()
    magnet.body.setEnabled(on && this.tableEnabled)
    this.show?.(index, on)
  }
}
