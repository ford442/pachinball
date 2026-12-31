import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SettingsManager } from '../src/game-elements/settings'

/** The Graphics setting became "Auto" by default (#671); `medium` used to be saved without being picked. */
describe('stored quality preset', () => {
  const data = new Map<string, string>()
  const stored = (value: object): void => void data.set('pachinball.settings', JSON.stringify(value))

  beforeEach(() => {
    data.clear()
    vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) })
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => void data.set(key, value),
      removeItem: (key: string) => void data.delete(key),
    })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('is Auto with nothing stored', () => {
    expect(SettingsManager.load().qualityPreset).toBe('auto')
  })

  it('reads an older build\'s medium as Auto, and keeps its low and high', () => {
    stored({ muted: true, qualityPreset: 'medium' })
    expect(SettingsManager.load()).toMatchObject({ muted: true, qualityPreset: 'auto' })
    for (const qualityPreset of ['low', 'high']) {
      stored({ qualityPreset })
      expect(SettingsManager.load().qualityPreset).toBe(qualityPreset)
    }
  })

  it('keeps a medium that was picked since', () => {
    SettingsManager.save({ ...SettingsManager.load(), qualityPreset: 'medium' })
    expect(SettingsManager.load().qualityPreset).toBe('medium')
    expect(SettingsManager.load()).not.toHaveProperty('qualityPresetVersion')
  })
})
