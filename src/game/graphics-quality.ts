/**
 * Runtime half of the graphics governor (#671; the pure half is `src/engine/graphics-governor.ts`).
 *
 * - Feeds it one sample per frame, as a frame-scheduler system in the `idle` phase: the frame
 *   interval, the frame's main-thread time, and GPU time from `timestamp-query` where there is one.
 * - Tells it what not to judge: boot, a track or cabinet being built, a tab coming back, a scene
 *   graph still compiling.
 * - Owns the hardware scaling level (`resolveRenderScale()`: DPR × platform cap × tier cap), and
 *   watches the DPR with a `(resolution: Xdppx)` query that is re-armed on every change (a query only
 *   matches the DPR it was made for). The rest of a level is drawn by `GameRenderer`.
 *
 * A lazy chunk (`GameRenderer.setupGraphicsQuality`): until it lands, the boot-time scale from
 * `applyHardwareScaling()` (no tier cap yet) holds.
 */

import { EngineInstrumentation } from '@babylonjs/core/Instrumentation/engineInstrumentation'
import type { Engine } from '@babylonjs/core/Engines/engine'
import type { WebGPUEngine } from '@babylonjs/core/Engines/webgpuEngine'
import { GraphicsGovernor, type GovernorCeiling, type GovernorInfo, type GraphicsLevel } from '../engine/graphics-governor'
import {
  areGovernorRungsEnabled,
  hardwareScalingLevelFor,
  isDynamicResolutionEnabled,
  resolveRenderScale,
  type RenderScaleTier,
} from '../engine/resolution-policy'
import { isMobileUserAgent } from '../engine/engine-options'
import { resolveGpuCapabilities } from '../engine/gpu-capabilities'
import type { FrameScheduler, FrameSystem } from '../core/frame-scheduler'
import type { StaticSceneInvalidation, StaticSceneTarget } from '../core/static-scene-gate'

/** Not judged: the first seconds of loading hitches, a rebuild, the first frames of a tab coming back. */
const HOLD_MS = { boot: 5000, rebuild: 3000, visible: 2000, compiling: 250 } as const

/** The gate reason `GameRenderer` raises for the governor's own steps. */
const QUALITY_TIER_REASON = 'quality-tier'

/** What may be drawn at most: the player's pick, or the detected tier on "Auto". */
export interface QualityCeiling {
  tier: RenderScaleTier
  heavyPasses: boolean
}

export interface GraphicsQualityHost {
  readonly engine: Engine | WebGPUEngine
  /** Aborted when the Game is disposed. */
  readonly signal: AbortSignal
  readonly scheduler: Pick<FrameScheduler, 'getTimings'>
  getCeiling(): QualityCeiling
  /** Draw everything of a level but its scale. Called with changes only. */
  draw(level: GraphicsLevel): void
  /** The scene graph is compiling a new generation. */
  isCompiling(): boolean
}

export interface GraphicsQualityInfo extends GovernorInfo {
  ceiling: QualityCeiling
  /** What the governor may move. */
  resolution: boolean
  rungs: boolean
  /** Where frame times come from. */
  source: 'gpu-timer' | 'frame-interval' | 'off'
  devicePixelRatio: number
}

export class GraphicsQuality implements StaticSceneTarget {
  readonly name = 'graphics-quality'
  private readonly host: GraphicsQualityHost
  private readonly resolution = isDynamicResolutionEnabled(location.search, navigator.webdriver === true)
  private readonly rungs = areGovernorRungsEnabled(location.search, navigator.webdriver === true)
  private readonly governor: GraphicsGovernor
  private instrumentation: EngineInstrumentation | null = null
  /** The last level drawn; a resolution step leaves everything else alone. */
  private drawn: GraphicsLevel
  private dprQuery: MediaQueryList | null = null
  private disposed = false

  constructor(host: GraphicsQualityHost) {
    this.host = host
    this.governor = new GraphicsGovernor({
      ceiling: this.governorCeiling(),
      resolution: this.resolution,
      rungs: this.rungs,
    })
    this.drawn = this.governor.level
  }

  start(): void {
    const { engine, signal } = this.host
    if (this.active && resolveGpuCapabilities(engine).gpuTimer && typeof engine.getGPUFrameTimeCounter === 'function') {
      this.instrumentation = new EngineInstrumentation(engine)
      this.instrumentation.captureGPUFrameTime = true
    }
    this.setScale(this.governor.level.scale)
    this.governor.hold(HOLD_MS.boot)
    this.watchDpr()
    document.addEventListener(
      'visibilitychange',
      () => {
        if (!document.hidden) this.governor.hold(HOLD_MS.visible)
      },
      { signal },
    )
  }

  /** The ceiling moved (a pick in the settings, reduced motion, the DPR): start from its top. */
  onCeilingChanged(reason: string): void {
    if (this.disposed) return
    this.apply(this.governor.setCeiling(this.governorCeiling(), reason))
  }

  /**
   * Take or undo one step by hand; false at either end of the ladder.
   * @public the browser specs and the console walk the ladder with it
   */
  step(direction: 'down' | 'up'): boolean {
    const level = this.governor.step(direction)
    if (level) this.apply(level)
    return level !== null
  }

  readonly frameSystem: FrameSystem = {
    phase: 'idle',
    name: 'graphics-governor',
    update: () => this.sample(),
  }

  getInfo(): GraphicsQualityInfo {
    return {
      ...this.governor.getInfo(),
      ceiling: this.host.getCeiling(),
      resolution: this.resolution,
      rungs: this.rungs,
      source: !this.active ? 'off' : this.instrumentation ? 'gpu-timer' : 'frame-interval',
      devicePixelRatio: window.devicePixelRatio || 1,
    }
  }

  // ── StaticSceneTarget: a new static scene (a track, a cabinet) costs hitches that say nothing ──

  thaw(invalidation: StaticSceneInvalidation): void {
    if (invalidation.shadows && invalidation.reason !== QUALITY_TIER_REASON) this.governor.hold(HOLD_MS.rebuild)
  }

  refreeze(pending: StaticSceneInvalidation): void {
    this.thaw(pending)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.dprQuery = null
    if (this.instrumentation) {
      this.instrumentation.captureGPUFrameTime = false
      this.instrumentation.dispose()
      this.instrumentation = null
    }
  }

  private get active(): boolean {
    return this.resolution || this.rungs
  }

  private governorCeiling(): GovernorCeiling {
    const { tier, heavyPasses } = this.host.getCeiling()
    const scaleAt = (quality: RenderScaleTier): number =>
      resolveRenderScale({
        devicePixelRatio: window.devicePixelRatio || 1,
        mobile: isMobileUserAgent(navigator.userAgent),
        quality,
        search: location.search,
      })
    return { tier, heavyPasses, maxScales: { high: scaleAt('high'), medium: scaleAt('medium'), low: scaleAt('low') } }
  }

  private apply(level: GraphicsLevel): void {
    const { drawn } = this
    if (
      level.tier !== drawn.tier ||
      level.heavyPasses !== drawn.heavyPasses ||
      level.reducedShadows !== drawn.reducedShadows ||
      level.reducedEffects !== drawn.reducedEffects
    ) {
      this.host.draw(level)
    }
    this.drawn = level
    this.setScale(level.scale)
  }

  private setScale(scale: number): void {
    const level = hardwareScalingLevelFor(scale)
    const engine = this.host.engine
    // setHardwareScalingLevel resizes; skip it when nothing moves.
    if (Math.abs(engine.getHardwareScalingLevel() - level) < 1e-6) return
    engine.setHardwareScalingLevel(level)
  }

  /** Each change re-arms a query for the new DPR (a browser zoom, a window dragged to another monitor). */
  private watchDpr(): void {
    if (this.disposed || typeof window.matchMedia !== 'function') return
    const query = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`)
    this.dprQuery = query
    query.addEventListener(
      'change',
      () => {
        if (this.disposed || this.dprQuery !== query) return
        console.log(`[Graphics] DPR changed: ${window.devicePixelRatio}`)
        this.onCeilingChanged('display changed')
        this.host.engine.resize()
        this.watchDpr()
      },
      { once: true, signal: this.host.signal },
    )
  }

  private sample(): void {
    if (this.disposed || !this.active) return
    if (this.host.isCompiling()) {
      this.governor.hold(HOLD_MS.compiling)
      return
    }
    // Nanoseconds; 0 until the first query resolves.
    const gpuMs = (this.instrumentation?.gpuFrameTimeCounter.current ?? 0) * 1e-6
    const next = this.governor.sample({
      intervalMs: this.host.engine.getDeltaTime(),
      cpuMs: this.host.scheduler.getTimings().total,
      gpuMs: gpuMs > 0 ? gpuMs : null,
    })
    if (!next) return
    const { step, reason } = this.governor.getInfo()
    console.log(`[Graphics] ${step}: ${next.scale.toFixed(3)}x, ${next.tier} (${reason})`)
    this.apply(next)
  }
}
