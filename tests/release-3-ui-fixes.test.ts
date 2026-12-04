/**
 * Release 3/5 (#577) defects that had no unit coverage: the HUD's "Best:" label and where the backbox
 * art is fetched from.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { updateHUD } from '../src/game/game-ui-hud'
import type { GameUIRuntimeState } from '../src/game/game-ui'

describe('updateHUD', () => {
  it('keeps the "Best:" label on the best-score read-out (it used to be a bare number)', () => {
    const best = { textContent: 'Best: 0' } as HTMLElement
    const state = { bestHudElement: best, scoreElement: null, livesElement: null, ballsElement: null, comboElement: null } as unknown as GameUIRuntimeState
    updateHUD(state, { score: 10, lives: 3, bestScore: 4200 })
    expect(best.textContent).toBe('Best: 4200')
  })
})

describe('backboxAssetUrl in a production build', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  it('is the bundled, same-origin copy: the CDN answers 404 for every file', async () => {
    vi.stubEnv('PROD', true)
    vi.stubEnv('DEV', false)
    vi.stubEnv('VITE_ASSET_URL', '')
    const { backboxAssetUrl } = await import('../src/config/api')
    const url = backboxAssetUrl('nexus/idle.png')
    expect(url).toBe('/backbox/nexus/idle.png')
    expect(url).not.toMatch(/^https?:/)
  })

  it('still honours an explicit VITE_ASSET_URL', async () => {
    vi.stubEnv('VITE_ASSET_URL', 'https://cdn.example')
    const { backboxAssetUrl } = await import('../src/config/api')
    expect(backboxAssetUrl('attract.png')).toBe('https://cdn.example/pachinball/backbox/attract.png')
  })
})
