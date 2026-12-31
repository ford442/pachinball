import { describe, it, expect } from 'vitest'
import { QualityTier } from '../src/game-elements/visual-language'
import {
  applyMobileQualityCap,
  detectQualityTier,
} from '../src/materials/material-core'
import {
  isMobileDevice,
  shouldForceLowQualityMobile,
} from '../src/engine/engine-options'

/** Safari on iPadOS and on a Mac send the same user agent. */
const MAC_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15'

function stubEngine(caps: { textureFloat: boolean; textureLOD: boolean }) {
  return {
    getCaps: () => caps,
  } as never
}

describe('isMobileDevice / shouldForceLowQualityMobile', () => {
  it('detects Android / Mobi UAs', () => {
    expect(isMobileDevice({ userAgent: 'Mozilla/5.0 (Linux; Android 14; Mobile)' })).toBe(true)
    expect(
      isMobileDevice({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148' }),
    ).toBe(true)
    expect(isMobileDevice({ userAgent: 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36' })).toBe(true)
    expect(isMobileDevice({ userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' })).toBe(false)
  })

  it('tells an iPad from a Mac by its touch points', () => {
    expect(isMobileDevice({ userAgent: MAC_UA, maxTouchPoints: 5 })).toBe(true)
    expect(isMobileDevice({ userAgent: MAC_UA, maxTouchPoints: 0 })).toBe(false)
    expect(isMobileDevice({ userAgent: MAC_UA })).toBe(false)
  })

  it('does not take a touch-screen Windows laptop for a tablet', () => {
    const userAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/141 Safari/537.36'
    expect(isMobileDevice({ userAgent, maxTouchPoints: 10 })).toBe(false)
  })

  it('forces LOW on low deviceMemory or saveData when mobile', () => {
    expect(
      shouldForceLowQualityMobile({
        userAgent: 'Mozilla/5.0 (Linux; Android 14; Mobile)',
        deviceMemory: 4,
      }),
    ).toBe(true)
    expect(
      shouldForceLowQualityMobile({
        userAgent: 'Mozilla/5.0 (Linux; Android 14; Mobile)',
        saveData: true,
      }),
    ).toBe(true)
    expect(
      shouldForceLowQualityMobile({
        userAgent: 'Mozilla/5.0 (Linux; Android 14; Mobile)',
        deviceMemory: 8,
        saveData: false,
      }),
    ).toBe(false)
    expect(
      shouldForceLowQualityMobile({
        userAgent: 'Mozilla/5.0 (X11; Linux x86_64)',
        deviceMemory: 2,
      }),
    ).toBe(false)
  })
})

describe('applyMobileQualityCap', () => {
  it('leaves desktop tiers unchanged', () => {
    expect(
      applyMobileQualityCap(QualityTier.HIGH, { userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' }),
    ).toBe(QualityTier.HIGH)
  })

  it('caps mobile HIGH to MEDIUM', () => {
    expect(
      applyMobileQualityCap(QualityTier.HIGH, {
        userAgent: 'Mozilla/5.0 (Linux; Android 14; Mobile)',
        deviceMemory: 8,
      }),
    ).toBe(QualityTier.MEDIUM)
  })

  it('caps an iPad at MEDIUM and leaves a Mac at HIGH', () => {
    expect(applyMobileQualityCap(QualityTier.HIGH, { userAgent: MAC_UA, maxTouchPoints: 5 })).toBe(QualityTier.MEDIUM)
    expect(applyMobileQualityCap(QualityTier.HIGH, { userAgent: MAC_UA, maxTouchPoints: 0 })).toBe(QualityTier.HIGH)
  })

  it('forces LOW on constrained mobile', () => {
    expect(
      applyMobileQualityCap(QualityTier.HIGH, {
        userAgent: 'Mozilla/5.0 (Linux; Android 14; Mobile)',
        deviceMemory: 3,
      }),
    ).toBe(QualityTier.LOW)
  })
})

describe('detectQualityTier', () => {
  it('maps GPU caps then applies mobile cap', () => {
    const highCaps = stubEngine({ textureFloat: true, textureLOD: true })
    expect(
      detectQualityTier(highCaps, { userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' }),
    ).toBe(QualityTier.HIGH)
    expect(
      detectQualityTier(highCaps, {
        userAgent: 'Mozilla/5.0 (Linux; Android 14; Mobile)',
        deviceMemory: 8,
      }),
    ).toBe(QualityTier.MEDIUM)
    expect(
      detectQualityTier(stubEngine({ textureFloat: false, textureLOD: true }), {
        userAgent: 'Mozilla/5.0 (X11; Linux x86_64)',
      }),
    ).toBe(QualityTier.LOW)
  })
})
