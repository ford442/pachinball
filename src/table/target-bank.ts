/**
 * Drop targets' gameplay state: which are up, which bank each belongs to, and what brings a downed
 * one back. Shared by `GameObjects` (which also moves and lights the meshes) and the headless replay
 * table (#528), so a target hit scores, completes its bank and comes back on the same steps with or
 * without a renderer.
 *
 * Two kinds share the list, in the order the table authored them:
 *
 *   - the pachinko catcher (index 0): a sensor ring that hides when hit and respawns on the timer.
 *     Its collider is left alone;
 *   - a playfield's targets (#658), which `drop`: a downed one's collider is off, so the ball rolls
 *     over it. In a `bank` it stays down until `resetBank`; alone it respawns on the same timer.
 *
 * On the C++ owner a collider is turned off through its collision groups, which the world snapshot
 * carries. The table as a whole is switched off during adventure (`setTableEnabled`), and that switch
 * must not raise a downed target when the table comes back, so both go through `syncCollider`.
 */

import type { PhysicsBody } from '../core/physics-api'

/** The id the pachinko catcher raises `target` with on every table; a playfield target may not take it. */
export const CATCHER_TARGET_ID = 'catcher'

export interface TargetSpec {
  /** What the rules' `target` event carries as `id`. */
  readonly id?: string
  /** The bank it completes with (`kind` of its `target` event, `id` of `bankComplete`). */
  readonly bank?: string
  /** A playfield target: its collider goes down with it. */
  readonly drops?: boolean
}

/** What a ball did by hitting a standing target. */
export interface TargetHit {
  readonly index: number
  readonly id?: string
  readonly bank?: string
  /** The last standing target of its bank went down with this hit. */
  readonly bankComplete: boolean
}

export class TargetBank {
  readonly bodies: PhysicsBody[] = []
  readonly active: boolean[] = []
  readonly respawnTimer: number[] = []
  private readonly specs: TargetSpec[] = []
  private tableEnabled = true

  constructor(private readonly respawnTime: () => number) {}

  add(body: PhysicsBody, spec: TargetSpec): void {
    this.bodies.push(body)
    this.specs.push(spec)
    this.active.push(true)
    this.respawnTimer.push(0)
  }

  clear(): void {
    this.bodies.length = 0
    this.specs.length = 0
    this.active.length = 0
    this.respawnTimer.length = 0
  }

  /** A playfield target, whose mesh drops (false: the catcher, which hides). */
  drops(index: number): boolean {
    return this.specs[index]?.drops === true
  }

  /**
   * Advance the respawn timers by `dt` (a fixed step). `respawned(i)` runs for each target that comes
   * back up this step; `standing(i)` for each that was already up (the rendered table pulses the
   * catcher). A banked target has no timer: it waits for `resetBank`.
   */
  update(dt: number, respawned?: (i: number) => void, standing?: (i: number) => void): void {
    for (let i = 0; i < this.active.length; i++) {
      if (!this.active[i]) {
        if (this.specs[i]?.bank !== undefined) continue
        const left = (this.respawnTimer[i] ?? 0) - dt
        this.respawnTimer[i] = left
        if (left <= 0) {
          this.raise(i)
          respawned?.(i)
        }
      } else {
        standing?.(i)
      }
    }
  }

  /**
   * Knock `body`'s target down; null when it is not a standing target (two balls on one target in one
   * step, or a contact dispatched after it fell). Whether the bank is complete is decided here, by
   * this hit, whatever the rules do about it next.
   */
  deactivate(body: PhysicsBody): TargetHit | null {
    const index = this.bodies.indexOf(body)
    if (index === -1 || !this.active[index]) return null
    this.active[index] = false
    this.respawnTimer[index] = this.respawnTime()
    this.syncCollider(index)
    const { id, bank } = this.specs[index]!
    const bankComplete = bank !== undefined && !this.specs.some((spec, i) => spec.bank === bank && this.active[i])
    return { index, id, bank, bankComplete }
  }

  /** Stand every downed target of `bank` up again; `raised(i)` for each. An unknown bank does nothing. */
  resetBank(bank: string, raised?: (i: number) => void): void {
    for (let i = 0; i < this.specs.length; i++) {
      if (this.specs[i]!.bank !== bank || this.active[i]) continue
      this.raise(i)
      raised?.(i)
    }
  }

  /** A run starts: everything up. */
  reset(): void {
    for (let i = 0; i < this.active.length; i++) this.raise(i)
  }

  /** The whole table's colliders go on or off (adventure); a downed target stays off. */
  setTableEnabled(enabled: boolean): void {
    this.tableEnabled = enabled
    for (let i = 0; i < this.bodies.length; i++) {
      if (this.drops(i)) this.syncCollider(i)
      else this.bodies[i]!.setEnabled(enabled)
    }
  }

  private raise(index: number): void {
    this.active[index] = true
    this.respawnTimer[index] = 0
    this.syncCollider(index)
  }

  private syncCollider(index: number): void {
    if (this.drops(index)) this.bodies[index]!.setEnabled(this.tableEnabled && this.active[index]!)
  }
}
