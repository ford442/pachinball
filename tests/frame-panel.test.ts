import { describe, expect, it } from 'vitest'
import { FRAME_PHASES, type FramePhaseTimings } from '../src/core/frame-scheduler'
import { formatFramePanel } from '../src/game/frame-panel'
import type { GraphicsQualityInfo } from '../src/game/graphics-quality'

const timings: FramePhaseTimings = {
  frames: 1,
  total: 4.2,
  phases: Object.fromEntries(FRAME_PHASES.map((phase) => [phase, 0.5])) as FramePhaseTimings['phases'],
}

const info = (over: Partial<GraphicsQualityInfo> = {}): GraphicsQualityInfo => ({
  level: { scale: 1, tier: 'high', heavyPasses: false, reducedShadows: false, reducedEffects: false },
  ceiling: { tier: 'high', heavyPasses: false },
  step: 'full',
  reason: 'start',
  minScale: 0.5,
  maxScale: 1,
  displayMs: null,
  changes: 0,
  resolution: true,
  rungs: true,
  source: 'frame-interval',
  devicePixelRatio: 1,
  ...over,
})

describe('formatFramePanel', () => {
  it('shows the tier, scale, active step and its reason', () => {
    const lowered = info({
      level: { scale: 0.5, tier: 'medium', heavyPasses: false, reducedShadows: true, reducedEffects: false },
      step: 'medium',
      reason: 'GPU 21.4 ms',
      displayMs: 1000 / 60,
      source: 'gpu-timer',
    })
    expect(formatFramePanel(timings, lowered)).toMatchObject({
      'quality tier': 'medium (of high)',
      'quality step': 'medium',
      'step reason': 'GPU 21.4 ms',
      'render scale': '0.500x (0.50–1.00)',
      display: '60 Hz',
      'frame times': 'gpu-timer',
    })
  })

  it('at the ceiling, before the display rate is known', () => {
    expect(formatFramePanel(timings, info())).toMatchObject({ 'quality tier': 'high', 'quality step': 'full', display: 'unknown' })
  })

  it('is only CPU time until the governor has loaded', () => {
    expect(Object.keys(formatFramePanel(timings, null))).toEqual(['cpu total', ...FRAME_PHASES])
  })
})
