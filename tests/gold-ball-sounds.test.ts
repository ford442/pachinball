/** The gold-ball cues are synthesized and request nothing from the host (#577: four `sounds/*.mp3` 404s per boot). */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadGoldBallSounds, type SoundSystemSynthState } from '../src/audio/sound-system-synth'

describe('loadGoldBallSounds', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('registers all four cues without a single fetch', async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const registered = new Map<string, { play(): void }>()
    const audioContext = { currentTime: 0, createOscillator: vi.fn(), createGain: vi.fn() }
    const state = { synthesizedSounds: registered, audioContext, sfxGain: {} } as unknown as SoundSystemSynthState
    await loadGoldBallSounds(state)
    expect(fetchSpy).not.toHaveBeenCalled()
    expect([...registered.keys()].sort()).toEqual(['gold-plated-collect', 'gold-plated-spawn', 'solid-gold-collect', 'solid-gold-spawn'])
  })
})
