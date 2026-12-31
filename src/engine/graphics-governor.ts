/**
 * The one controller that trades picture quality for frame rate (#671). It replaced Babylon's
 * `SceneOptimizer`, the one-shot quality-tier drop, the effects' own fps tier and the separate
 * dynamic-resolution controller, which did not know about each other and mostly could not recover.
 *
 * One ordered ladder: resolution → heavy passes → shadow quality → MEDIUM → LOW → fewer effects, and
 * on the last rung, resolution again down to `MIN_RENDER_SCALE`. Steps up undo them in reverse. Image
 * processing and anti-aliasing are never on the ladder.
 *
 * Feed it one sample per frame. It judges windows of about half a second, not single frames, so mixed
 * 16 / 33 ms pacing counts as slow and one hitch does not.
 *
 * What a window can mean:
 * - With a GPU timer: frames are missed and the GPU is over its share → down. The CPU is → the
 *   resolution rungs are skipped, because fewer pixels do not help it. Neither is → not graphics.
 * - Without one, the frame interval is all there is, and a capped display looks like a slow GPU. A
 *   steady interval at a real refresh rate with a short CPU frame is a cap: nothing steps. Once the
 *   display has shown a faster rate, or steps down have been needed, the same reading is ambiguous (battery saver, or a GPU locked to
 *   every second refresh), so the ladder is tried; if the interval has not moved by the resolution
 *   floor it was a cap, and everything taken is given back.
 *
 * Pure (no Babylon, no clock: time is the sum of the intervals), and lazily loaded with
 * `src/game/graphics-quality.ts`.
 */

import { MIN_RENDER_SCALE, type RenderScaleTier } from './resolution-policy'

/** The structural rungs, in the order they are taken. */
export type GovernorRung = 'heavy-passes' | 'shadows' | 'medium' | 'low' | 'effects'

/** What should be drawn right now. */
export interface GraphicsLevel {
  /** Backbuffer pixels per CSS pixel. */
  scale: number
  tier: RenderScaleTier
  /** SSAO / SSR / motion blur may run (the tier still has to be HIGH). */
  heavyPasses: boolean
  /** Key-light shadows take their cheaper settings. */
  reducedShadows: boolean
  /** Fewer particles, no enhanced impact effects. */
  reducedEffects: boolean
}

export interface GovernorCeiling {
  /** The tier the player picked, or the detected one on "Auto". */
  tier: RenderScaleTier
  /** Highest render scale on this display at each tier (`resolveRenderScale`). */
  maxScales: Readonly<Record<RenderScaleTier, number>>
  /** The HIGH-only passes exist here; without them that rung is left out. */
  heavyPasses: boolean
}

export interface GovernorOptions {
  ceiling: GovernorCeiling
  /** The render scale may move (`?dynres=0` and a pinned scale stop it). */
  resolution: boolean
  /** The structural rungs may be taken (`?noopt=1` stops them). */
  rungs: boolean
}

export interface GovernorSample {
  /** Milliseconds since the previous frame. */
  intervalMs: number
  /** Main-thread time of the frame. */
  cpuMs: number
  /** GPU time of a recent frame; null without a timer, or before its first result. */
  gpuMs: number | null
}

export interface GovernorInfo {
  level: GraphicsLevel
  /** The last rung taken, `resolution`, or `full`. */
  step: GovernorRung | 'resolution' | 'full'
  /** Why the level last moved, or why it is not moving. */
  reason: string
  minScale: number
  maxScale: number
  /** The display's frame interval, once known. */
  displayMs: number | null
  changes: number
}

/** Frames are held to 60 Hz, or to the display's rate when that is lower. */
const TARGET_MS = 1000 / 60
/** Mean interval over the target by this much: frames are being missed. */
const MISSED = 1.1
/** At or under this much: the display's rate is being met. */
const MET = 1.05
/** The share of the target one of GPU / CPU may take (14 ms of a 60 Hz frame). */
const BUSY = 0.84
/** A step up needs the GPU below these shares, so that there is room for what comes back. */
const ROOM = { scale: 0.65, rung: 0.5 } as const
/** A frame this short would have made 60 Hz: something other than us set the pace. */
const SHORT_MS = 0.8 * TARGET_MS

/** Refresh rates below 60 Hz that displays and battery savers really use. */
const CAPPED_RATES = [30, 40, 48, 50] as const
const RATE_TOLERANCE = 0.04
/** Nothing caps a display below this rate: a slower steady interval is work. */
const SLOWEST_CAP_MS = 1000 / 24
/** Largest (p90 − p10) / median of a window that counts as steady. */
const STEADY_SPREAD = 0.25

const WINDOW_MS = 500
/** A slow device still needs a few frames to be judged by. */
const WINDOW_MIN_FRAMES = 8
/** A longer gap is a stall (a breakpoint, a suspended tab), not a frame. */
const GAP_MS = 2000

const DOWN_WINDOWS = 2
const UP_WINDOWS = { scale: 4, rung: 16 } as const
/** A step up that is undone multiplies the wait for the next one, up to this. */
const MAX_BACKOFF = 16
/** ...until one has held this long. */
const HELD_MS = 30_000

const SCALE_STEP = 0.125
/** This far over the target, the resolution moves two steps at a time. */
const FAR_OVER = 1.5
/** Ignored after a step: the graph rebuilds, and after a rung shaders compile. */
const SETTLE_MS = { scale: 500, rung: 2000 } as const
/** Least time between two structural steps down / before one back up. */
const RUNG_GAP_MS = { down: 3000, up: 12_000 } as const

/** Steps an ambiguous cap is tried for before it is believed. */
const TRIAL_MIN_STEPS = 4
const TRIAL_UNCHANGED = 0.05

interface Position {
  scale: number
  rung: number
}

interface WindowStats {
  mean: number
  median: number
  steady: boolean
  cpu: number
  gpu: number | null
}

interface Trial {
  from: Position
  median: number
  steps: number
}

const near = (a: number, b: number, tolerance: number): boolean => Math.abs(a / b - 1) <= tolerance

/** The refresh interval of a capped display this is, or null. */
function cappedInterval(ms: number): number | null {
  const closest = CAPPED_RATES.map((hz) => 1000 / hz).sort((a, b) => Math.abs(a - ms) - Math.abs(b - ms))[0]!
  return near(ms, closest, RATE_TOLERANCE) ? closest : null
}

export class GraphicsGovernor {
  private readonly resolution: boolean
  private readonly rungsAllowed: boolean
  private ceiling: GovernorCeiling
  private rungs: GovernorRung[] = []
  private position: Position
  private displayMs: number | null = null

  private intervals: number[] = []
  private elapsed = 0
  private cpuSum = 0
  private gpuSum = 0
  private gpuCount = 0

  private ignoreMs = 0
  private overWindows = 0
  private underWindows = 0
  private backoff = 1
  private lastMove: 'up' | 'down' | null = null
  private sinceMove = 0
  private sinceRung = Number.POSITIVE_INFINITY
  private trial: Trial | null = null

  private changes = 0
  private reason = 'start'

  constructor(options: GovernorOptions) {
    this.resolution = options.resolution
    this.rungsAllowed = options.rungs
    this.ceiling = options.ceiling
    this.position = { scale: options.ceiling.maxScales[options.ceiling.tier], rung: 0 }
    this.setCeiling(options.ceiling, 'start')
  }

  /** A tier was picked, or the display changed: start again from the top of the new ladder. */
  setCeiling(ceiling: GovernorCeiling, reason: string): GraphicsLevel {
    this.ceiling = ceiling
    this.rungs = []
    if (this.rungsAllowed) {
      if (ceiling.tier === 'high' && ceiling.heavyPasses) this.rungs.push('heavy-passes')
      this.rungs.push('shadows')
      if (ceiling.tier === 'high') this.rungs.push('medium')
      if (ceiling.tier !== 'low') this.rungs.push('low')
      this.rungs.push('effects')
    }
    this.position = { scale: this.maxScale, rung: 0 }
    this.reason = reason
    this.backoff = 1
    this.lastMove = null
    this.trial = null
    this.hold(SETTLE_MS.rung)
    return this.level
  }

  private get maxScale(): number {
    return this.ceiling.maxScales[this.ceiling.tier]
  }

  get level(): GraphicsLevel {
    const taken = this.rungs.slice(0, this.position.rung)
    const tier = this.tierAt(this.position.rung)
    return {
      scale: Math.min(this.position.scale, this.ceiling.maxScales[tier]),
      tier,
      heavyPasses: this.ceiling.heavyPasses && tier === 'high' && !taken.includes('heavy-passes'),
      reducedShadows: taken.includes('shadows'),
      reducedEffects: taken.includes('effects'),
    }
  }

  getInfo(): GovernorInfo {
    const { level } = this
    return {
      level,
      step: this.rungs[this.position.rung - 1] ?? (level.scale < this.maxScale - 1e-6 ? 'resolution' : 'full'),
      reason: this.reason,
      minScale: this.resolution ? this.lowestScale() : this.maxScale,
      maxScale: this.maxScale,
      displayMs: this.displayMs,
      changes: this.changes,
    }
  }

  /** Ignore the next `ms`: boot, a table rebuild, a tab coming back. A longer hold already set stands. */
  hold(ms: number): void {
    this.ignoreMs = Math.max(this.ignoreMs, ms)
    this.resetWindow()
    this.overWindows = 0
    this.underWindows = 0
  }

  /** One frame. Returns the new level on the frame it changes, else null. */
  sample(frame: GovernorSample): GraphicsLevel | null {
    const { intervalMs, cpuMs, gpuMs } = frame
    if (!Number.isFinite(intervalMs) || intervalMs <= 0) return null
    if (intervalMs > GAP_MS) {
      this.resetWindow()
      return null
    }
    this.sinceMove += intervalMs
    this.sinceRung += intervalMs
    if (this.ignoreMs > 0) {
      this.ignoreMs -= intervalMs
      return null
    }
    this.intervals.push(intervalMs)
    this.elapsed += intervalMs
    this.cpuSum += cpuMs
    if (gpuMs !== null && gpuMs > 0) {
      this.gpuSum += gpuMs
      this.gpuCount++
    }
    if (this.elapsed < WINDOW_MS || this.intervals.length < WINDOW_MIN_FRAMES) return null
    const stats = this.closeWindow()
    return this.judge(stats) ? this.level : null
  }

  /** Take or undo one step by hand, for tests and the console. Null at either end of the ladder. */
  step(direction: 'down' | 'up'): GraphicsLevel | null {
    const moved = direction === 'down' ? this.down('manual', false, 1) : this.up('manual')
    return moved ? this.level : null
  }

  // ── Judging ─────────────────────────────────────────────────────────────────────────────────

  private judge(w: WindowStats): boolean {
    this.learnFasterDisplay(w)
    const target = Math.max(TARGET_MS, this.displayMs ?? 0)

    if (w.mean <= target * MISSED) {
      this.trial = null
      this.overWindows = 0
      return this.judgeRoom(w, target)
    }

    this.underWindows = 0
    this.overWindows++
    // One odd window is not a trend, and a cap has to look like one twice as well.
    if (this.overWindows < DOWN_WINDOWS) return false

    const capLike = w.steady && w.median <= SLOWEST_CAP_MS && w.cpu <= SHORT_MS && (w.gpu ?? 0) <= SHORT_MS
    if (capLike && this.acceptCap(w)) return this.capFound(w.median)

    const busy = target * BUSY
    if (w.gpu !== null && w.gpu <= busy) {
      // The GPU keeps up. A busy CPU is helped by drawing less, not by drawing it smaller.
      if (w.cpu <= busy) {
        this.reason = 'frames late, but neither GPU nor CPU is busy'
        return false
      }
      return this.down(`CPU ${w.cpu.toFixed(1)} ms`, true, 1)
    }

    if (capLike) {
      if (!this.trial || !near(w.median, this.trial.median, TRIAL_UNCHANGED)) {
        this.trial = { from: { ...this.position }, median: w.median, steps: 0 }
      } else if (this.trial.steps >= TRIAL_MIN_STEPS && !this.canLowerScale()) {
        return this.capFound(w.median)
      }
    } else {
      this.trial = null
    }

    const cause = w.gpu !== null ? `GPU ${w.gpu.toFixed(1)} ms` : `frame ${w.mean.toFixed(1)} ms`
    const moved = this.down(cause, false, w.mean > target * FAR_OVER ? 2 : 1)
    if (moved && this.trial) this.trial.steps++
    // Nothing left to take, and none of it helped: it never was the graphics.
    if (!moved && this.trial && this.trial.steps > 0 && this.position.rung === this.rungs.length) {
      return this.capFound(w.median)
    }
    return moved
  }

  /** The rate is met: step back up once there is room, and there has been for long enough. */
  private judgeRoom(w: WindowStats, target: number): boolean {
    if (this.lastMove === 'up' && this.sinceMove > HELD_MS) this.backoff = 1
    const kind = this.nextUp()
    if (kind === null) {
      this.underWindows = 0
      return false
    }
    const room = w.mean <= target * MET && w.cpu <= target * BUSY && (w.gpu === null || w.gpu < target * ROOM[kind])
    if (!room) {
      this.underWindows = 0
      return false
    }
    if (++this.underWindows < UP_WINDOWS[kind] * this.backoff) return false
    if (kind === 'rung' && this.sinceRung < RUNG_GAP_MS.up) return false
    return this.up('room to spare')
  }

  /** Whether a steady, idle, slow window can be taken as the display's own rate straight away. */
  private acceptCap(w: WindowStats): boolean {
    // The timer says the GPU is idle too: nothing here is holding the frames back.
    if (w.gpu !== null) return true
    // Once steps down have been needed, a slow interval may well be the work that is left.
    return this.displayMs === null && this.lastMove === null && cappedInterval(w.median) !== null
  }

  private capFound(ms: number): boolean {
    this.displayMs = cappedInterval(ms) ?? ms
    this.reason = `display runs at ${Math.round(1000 / this.displayMs)} Hz`
    this.overWindows = 0
    const from = this.trial?.from
    this.trial = null
    if (!from || (from.scale === this.position.scale && from.rung === this.position.rung)) return false
    this.position = from
    this.lastMove = null
    this.moved(SETTLE_MS.rung)
    this.sinceRung = 0
    return true
  }

  /** A steady window faster than the known rate, or frames well under it, prove a faster display. */
  private learnFasterDisplay(w: WindowStats): void {
    const known = this.displayMs
    if (known === null) {
      if (w.steady && w.median <= TARGET_MS * MET) this.displayMs = w.median
      return
    }
    if (w.steady && w.median < known * (1 - 2 * RATE_TOLERANCE)) this.displayMs = w.median
    else if (w.mean < known * 0.85) this.displayMs = Math.min(known, TARGET_MS)
  }

  // ── Moving ──────────────────────────────────────────────────────────────────────────────────

  private tierAt(rung: number): RenderScaleTier {
    const taken = this.rungs.slice(0, rung)
    return taken.includes('low') ? 'low' : taken.includes('medium') ? 'medium' : this.ceiling.tier
  }

  /** The floor of the first resolution stretch: half the ceiling. */
  private upperFloor(): number {
    return Math.min(this.maxScale, Math.max(MIN_RENDER_SCALE, this.maxScale / 2))
  }

  /** The floor right now: past the last rung only pixels are left to give. */
  private lowestScale(): number {
    const last = this.rungs.length > 0 && this.position.rung === this.rungs.length
    return last ? Math.min(this.maxScale, MIN_RENDER_SCALE) : this.upperFloor()
  }

  private canLowerScale(): boolean {
    return this.resolution && this.level.scale > this.lowestScale() + 1e-6
  }

  private down(cause: string, skipResolution: boolean, scaleSteps: number): boolean {
    if (!skipResolution && this.canLowerScale()) {
      this.noteBounce()
      this.position.scale = Math.max(this.lowestScale(), this.level.scale - SCALE_STEP * scaleSteps)
      this.reason = cause
      this.moved(SETTLE_MS.scale)
      return true
    }
    if (this.position.rung >= this.rungs.length) return false
    if (cause !== 'manual' && this.sinceRung < RUNG_GAP_MS.down) return false
    this.noteBounce()
    this.position.rung++
    this.reason = cause
    this.sinceRung = 0
    this.moved(SETTLE_MS.rung)
    return true
  }

  private noteBounce(): void {
    if (this.lastMove === 'up') this.backoff = Math.min(MAX_BACKOFF, this.backoff * 2)
    this.lastMove = 'down'
  }

  /** What the next step up gives back; null at the top. */
  private nextUp(): 'scale' | 'rung' | null {
    const { scale, rung } = this.position
    if (rung > 0) {
      const tail = this.resolution && rung === this.rungs.length && scale < this.upperFloor() - 1e-6
      return tail && scale < this.ceiling.maxScales[this.tierAt(rung)] - 1e-6 ? 'scale' : 'rung'
    }
    return scale < this.maxScale - 1e-6 ? 'scale' : null
  }

  private up(cause: string): boolean {
    const kind = this.nextUp()
    if (kind === null) return false
    if (kind === 'scale') {
      this.position.scale = Math.min(this.maxScale, this.position.scale + SCALE_STEP)
    } else {
      this.position.rung--
      this.sinceRung = 0
    }
    this.reason = cause
    this.lastMove = 'up'
    this.moved(SETTLE_MS[kind])
    return true
  }

  private moved(settleMs: number): void {
    this.changes++
    this.sinceMove = 0
    this.hold(settleMs)
  }

  // ── Window ──────────────────────────────────────────────────────────────────────────────────

  private resetWindow(): void {
    this.intervals.length = 0
    this.elapsed = 0
    this.cpuSum = 0
    this.gpuSum = 0
    this.gpuCount = 0
  }

  private closeWindow(): WindowStats {
    const sorted = [...this.intervals].sort((a, b) => a - b)
    const n = sorted.length
    const at = (q: number): number => sorted[Math.min(n - 1, Math.floor(q * n))]!
    const median = at(0.5)
    const stats: WindowStats = {
      mean: this.elapsed / n,
      median,
      steady: (at(0.9) - at(0.1)) / median <= STEADY_SPREAD,
      cpu: this.cpuSum / n,
      gpu: this.gpuCount > 0 ? this.gpuSum / this.gpuCount : null,
    }
    this.resetWindow()
    return stats
  }
}
