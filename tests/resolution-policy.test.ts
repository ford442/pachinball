/**
 * Resolution policy (#488 §3): DPR-aware render scale with platform and tier caps.
 * What steps below it is `graphics-governor.test.ts`.
 */

import { describe, it, expect } from 'vitest'
import {
  MIN_RENDER_SCALE,
  areGovernorRungsEnabled,
  hardwareScalingLevelFor,
  isDynamicResolutionEnabled,
  parseRenderScaleOverride,
  resolveRenderScale,
} from '../src/engine/resolution-policy'

describe('resolveRenderScale', () => {
  it('a DPR-3 phone on MEDIUM renders at ≥ 1.5x CSS pixels (the #488 acceptance)', () => {
    expect(resolveRenderScale({ devicePixelRatio: 3, mobile: true, quality: 'medium' })).toBeGreaterThanOrEqual(1.5)
  })

  it('caps at 1.5 on mobile and 2 on desktop', () => {
    expect(resolveRenderScale({ devicePixelRatio: 3, mobile: true, quality: 'high' })).toBe(1.5)
    expect(resolveRenderScale({ devicePixelRatio: 3, mobile: false, quality: 'high' })).toBe(2)
    expect(resolveRenderScale({ devicePixelRatio: 1.25, mobile: false, quality: 'high' })).toBe(1.25)
  })

  it('applies the quality-tier cap', () => {
    expect(resolveRenderScale({ devicePixelRatio: 2, mobile: false, quality: 'medium' })).toBe(1.5)
    expect(resolveRenderScale({ devicePixelRatio: 3, mobile: true, quality: 'low' })).toBe(1)
    expect(resolveRenderScale({ devicePixelRatio: 2, mobile: false, quality: null })).toBe(2)
  })

  it('never goes below the minimum, and survives a junk DPR', () => {
    expect(resolveRenderScale({ devicePixelRatio: 0.25, mobile: false, quality: 'high' })).toBe(MIN_RENDER_SCALE)
    expect(resolveRenderScale({ devicePixelRatio: Number.NaN, mobile: false, quality: 'high' })).toBe(1)
  })

  it('?renderScale= pins the scale and turns dynamic resolution off', () => {
    expect(resolveRenderScale({ devicePixelRatio: 3, mobile: true, quality: 'low', search: '?renderScale=1.25' })).toBe(1.25)
    expect(parseRenderScaleOverride('?renderScale=0.1')).toBe(MIN_RENDER_SCALE)
    expect(parseRenderScaleOverride('?renderScale=abc')).toBeNull()
    expect(isDynamicResolutionEnabled('')).toBe(true)
    expect(isDynamicResolutionEnabled('?dynres=0')).toBe(false)
    expect(isDynamicResolutionEnabled('?renderScale=1')).toBe(false)
    // Automation: off unless asked for.
    expect(isDynamicResolutionEnabled('', true)).toBe(false)
    expect(isDynamicResolutionEnabled('?dynres=1', true)).toBe(true)
    expect(isDynamicResolutionEnabled('?dynres=1&renderScale=1', true)).toBe(false)
  })

  it('the governor\'s rungs run for players, not under ?noopt=1, and under automation only on request', () => {
    expect(areGovernorRungsEnabled('')).toBe(true)
    expect(areGovernorRungsEnabled('?noopt=1')).toBe(false)
    expect(areGovernorRungsEnabled('', true)).toBe(false)
    expect(areGovernorRungsEnabled('?governor=1', true)).toBe(true)
    expect(areGovernorRungsEnabled('?governor=1&noopt=1', true)).toBe(false)
  })

  it('converts to a hardware scaling level', () => {
    expect(hardwareScalingLevelFor(2)).toBe(0.5)
    expect(hardwareScalingLevelFor(1)).toBe(1)
  })
})
