import { describe, expect, it } from 'vitest'
import {
  GraphicsGovernor,
  type GovernorCeiling,
  type GovernorOptions,
  type GovernorSample,
  type GraphicsLevel,
} from '../src/engine/graphics-governor'

const HIGH: GovernorCeiling = { tier: 'high', maxScales: { high: 2, medium: 1.5, low: 1 }, heavyPasses: true }
const HZ60 = 1000 / 60

function make(options: Partial<GovernorOptions> = {}): GraphicsGovernor {
  return new GraphicsGovernor({ ceiling: HIGH, resolution: true, rungs: true, ...options })
}

type Load = (level: GraphicsLevel, frame: number) => GovernorSample

/** Run `seconds` of frames whose cost may depend on what is being drawn; every level change, in order. */
function run(g: GraphicsGovernor, seconds: number, load: Load): GraphicsLevel[] {
  const changes: GraphicsLevel[] = []
  let ms = 0
  for (let i = 0; ms < seconds * 1000; i++) {
    const frame = load(g.level, i)
    ms += frame.intervalMs
    const next = g.sample(frame)
    if (next) changes.push(next)
  }
  return changes
}

/** A display at `hz` with `cpuMs` of work and a couple of milliseconds of timing jitter. */
const display = (hz: number, cpuMs = 5, gpuMs: number | null = null): Load => (_, i) => ({
  intervalMs: 1000 / hz + (i % 3) - 1,
  cpuMs,
  gpuMs,
})

/** GPU milliseconds of a level, for a GPU that needs `full` at the top of the HIGH ladder. */
function gpuCost(level: GraphicsLevel, full: number): number {
  const passes = level.tier === 'high' ? (level.heavyPasses ? 1 : 0.7) : level.tier === 'medium' ? 0.6 : 0.4
  return full * passes * (level.reducedShadows ? 0.9 : 1) * (level.scale / 2) ** 2
}

/** A vsynced 60 Hz display: a frame that misses one refresh waits for the next. */
const vsynced = (full: number, timer: boolean): Load => (level, i) => {
  // Work varies frame to frame, as it does in play.
  const gpu = gpuCost(level, full) * (0.85 + 0.3 * ((i * 7) % 10) / 9)
  return { intervalMs: Math.ceil(gpu / HZ60) * HZ60, cpuMs: 5, gpuMs: timer ? gpu : null }
}

describe('GraphicsGovernor: a display that sets the pace', () => {
  it.each([30, 40, 48, 50, 60, 90, 120, 144])('never steps down on a steady %i Hz display with short CPU frames', (hz) => {
    for (const gpu of [null, 6]) {
      const g = make()
      expect(run(g, 120, display(hz, 5, gpu))).toEqual([])
      expect(g.getInfo().step).toBe('full')
    }
  })

  it('knows the rate it found', () => {
    const g = make()
    run(g, 5, display(50))
    expect(g.getInfo().displayMs).toBeCloseTo(20, 1)
    expect(g.getInfo().reason).toBe('display runs at 50 Hz')
  })

  it('gives everything back when a display that ran at 60 Hz turns out to be capped at 30 (battery saver)', () => {
    const g = make()
    run(g, 10, display(60))
    run(g, 60, display(30))
    expect(g.getInfo()).toMatchObject({ step: 'full', reason: 'display runs at 30 Hz' })
    expect(run(g, 120, display(30))).toEqual([])
    // And back on the charger: still nothing to do.
    expect(run(g, 60, display(60))).toEqual([])
  })

  it('with a GPU timer a new cap needs no trying out', () => {
    const g = make()
    run(g, 10, display(60, 5, 6))
    expect(run(g, 60, display(30, 5, 6))).toEqual([])
  })

  it('still steps down when a capped display is missed as well', () => {
    const g = make()
    run(g, 5, display(30))
    expect(run(g, 20, (_, i) => ({ intervalMs: i % 2 ? 66.7 : 33.3, cpuMs: 5, gpuMs: null })).length).toBeGreaterThan(0)
  })

  it('does not take a slow steady interval with a busy CPU for a cap', () => {
    const g = make()
    expect(run(g, 20, display(30, 28)).length).toBeGreaterThan(0)
  })
})

describe('GraphicsGovernor: a slow GPU', () => {
  it.each([true, false])('steps down until frames are met, then stays put (GPU timer: %s)', (timer) => {
    const g = make()
    expect(run(g, 60, vsynced(40, timer)).length).toBeGreaterThan(0)
    expect(gpuCost(g.level, 40)).toBeLessThan(HZ60)
    // No flicker: over the next three minutes only the rare probe up, and never a structural one per few seconds.
    const later = run(g, 180, vsynced(40, timer))
    expect(later.length).toBeLessThanOrEqual(16)
  })

  it('steps down on a GPU locked to every second refresh of a 60 Hz display', () => {
    const g = make()
    run(g, 5, display(60))
    // Perfectly steady 33.3 ms until the GPU fits in one refresh.
    run(g, 30, (level) => ({ intervalMs: Math.ceil(gpuCost(level, 28) / HZ60) * HZ60, cpuMs: 5, gpuMs: null }))
    expect(gpuCost(g.level, 28)).toBeLessThan(HZ60)
    expect(g.getInfo().displayMs).toBeLessThan(18)
  })

  it('takes the ladder in order, and gives it back in reverse', () => {
    const g = make()
    const slow = display(10, 5, 95)
    const down = run(g, 90, slow)
    const name = (l: GraphicsLevel): string =>
      [l.scale, l.tier, l.heavyPasses ? 'heavy' : '', l.reducedShadows ? 'shadows-' : '', l.reducedEffects ? 'effects-' : ''].filter(Boolean).join(' ')
    expect(down.map(name)).toEqual([
      '1.75 high heavy',
      '1.5 high heavy',
      '1.25 high heavy',
      '1 high heavy',
      '1 high',
      '1 high shadows-',
      '1 medium shadows-',
      '1 low shadows-',
      '1 low shadows- effects-',
      '0.75 low shadows- effects-',
      '0.5 low shadows- effects-',
    ])
    const up = run(g, 300, display(60, 4, 3))
    expect(g.getInfo().step).toBe('full')
    expect(g.level).toEqual(make().level)
    // Structural rungs come back one at a time, in reverse.
    expect([...new Set(up.map((l) => name({ ...l, scale: 1 })))]).toEqual([
      '1 low shadows- effects-',
      '1 low shadows-',
      '1 medium shadows-',
      '1 high shadows-',
      '1 high',
      '1 high heavy',
    ])
  })

  it('recovers without a GPU timer too', () => {
    const g = make()
    run(g, 60, (_, i) => ({ intervalMs: i % 3 ? 50 : 66.7, cpuMs: 5, gpuMs: null }))
    expect(g.level.tier).toBe('low')
    run(g, 300, display(60))
    expect(g.level).toEqual(make().level)
  })

  it('leaves the resolution alone when the timer says the CPU is the slow one', () => {
    const g = make()
    const [first] = run(g, 5, display(30, 28, 6))
    expect(first).toMatchObject({ scale: 2, heavyPasses: false })
  })

  it('does nothing about late frames that neither GPU nor CPU explains', () => {
    const g = make()
    expect(run(g, 30, (_, i) => ({ intervalMs: i % 2 ? 16.7 : 50, cpuMs: 4, gpuMs: 5 }))).toEqual([])
  })

  it('waits longer after every step up that did not hold', () => {
    const g = make()
    // Exactly one resolution step too expensive at the top.
    const times: number[] = []
    let ms = 0
    for (let i = 0; ms < 240_000; i++) {
      const over = g.level.scale > 1.9
      const frame = { intervalMs: over ? (i % 2 ? HZ60 : 2 * HZ60) : HZ60, cpuMs: 5, gpuMs: null }
      ms += frame.intervalMs
      const next = g.sample(frame)
      if (next && next.scale > 1.9) times.push(ms)
    }
    const waits = times.slice(1).map((t, i) => t - times[i]!)
    expect(waits.length).toBeGreaterThan(3)
    for (let i = 1; i < 4; i++) expect(waits[i]!).toBeGreaterThan(waits[i - 1]! * 1.4)
  })
})

describe('GraphicsGovernor: what it ignores', () => {
  it('ignores held time, and a single hitch', () => {
    const g = make()
    g.hold(5000)
    expect(run(g, 4.9, display(12, 5, 60))).toEqual([])
    expect(run(g, 30, (_, i) => ({ intervalMs: i % 60 === 0 ? 200 : HZ60, cpuMs: 5, gpuMs: 5 }))).toEqual([])
  })

  it('ignores a gap longer than any frame, and nonsense intervals', () => {
    const g = make()
    expect(g.sample({ intervalMs: 60_000, cpuMs: 5, gpuMs: null })).toBeNull()
    expect(g.sample({ intervalMs: Number.NaN, cpuMs: 5, gpuMs: null })).toBeNull()
    expect(g.sample({ intervalMs: 0, cpuMs: 5, gpuMs: null })).toBeNull()
  })
})

describe('GraphicsGovernor: the ceiling', () => {
  it('never goes above the tier it was given, and leaves out rungs that tier does not have', () => {
    const g = make({ ceiling: { ...HIGH, tier: 'medium', heavyPasses: false } })
    expect(g.level.heavyPasses).toBe(false)
    const down = run(g, 90, display(10, 5, 95))
    expect(down.every((l) => l.tier !== 'high')).toBe(true)
    run(g, 300, display(60, 4, 3))
    expect(g.level).toMatchObject({ tier: 'medium', scale: 1.5, reducedShadows: false, reducedEffects: false })
  })

  it('a new ceiling starts from its top', () => {
    const g = make()
    run(g, 90, display(10, 5, 95))
    expect(g.setCeiling({ ...HIGH, tier: 'medium' }, 'player chose medium')).toMatchObject({ tier: 'medium', scale: 1.5, reducedShadows: false })
    expect(g.getInfo().reason).toBe('player chose medium')
  })

  it('resolution or rungs can be switched off, and a pinned scale holds on every tier', () => {
    const pinned = { high: 3, medium: 3, low: 3 }
    const rungsOnly = make({ resolution: false, ceiling: { ...HIGH, maxScales: pinned } })
    expect(run(rungsOnly, 90, display(10, 5, 95)).every((l) => l.scale === 3)).toBe(true)
    expect(rungsOnly.level.tier).toBe('low')
    const scaleOnly = make({ rungs: false })
    expect(run(scaleOnly, 90, display(10, 5, 95)).at(-1)).toMatchObject({ scale: 1, tier: 'high', heavyPasses: true })
    expect(run(make({ rungs: false, resolution: false }), 60, display(10, 5, 95))).toEqual([])
  })

  it('steps by hand to both ends of the ladder', () => {
    const g = make()
    let steps = 0
    while (g.step('down')) steps++
    expect(steps).toBe(8 + 5 + 4)
    while (g.step('up')) steps--
    expect(steps).toBe(0)
    expect(g.level).toEqual(make().level)
  })
})
