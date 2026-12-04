/**
 * Every default backbox clip / poster / character path the config hands out must be a file that ships in
 * public/backbox (#577): `adventure.mp4` / `adventure.png` were requested on every adventure run but never
 * existed, and the host answers a missing file with a redirect off-site, so the production smoke saw
 * `https://www.noahcohn.com/404.1ink` as a failed request.
 */
import { existsSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { GameConfig } from '../src/config'

const PUBLIC = path.resolve(__dirname, '..', 'public')

describe('default backbox media', () => {
  const backbox = GameConfig.backbox as unknown as Record<string, unknown>
  const keys = Object.keys(backbox).filter((k) => /(Video|Image|Character)Path$/.test(k))

  it('finds the path getters', () => {
    expect(keys.length).toBeGreaterThanOrEqual(10)
  })

  it.each(keys)('%s is empty or a shipped file', (key) => {
    const value = backbox[key]
    if (typeof value !== 'string' || value === '') return
    const rel = value.slice(value.indexOf('backbox/'))
    expect(rel.startsWith('backbox/'), `${key}=${value}`).toBe(true)
    expect(existsSync(path.join(PUBLIC, rel)), `${key} -> public/${rel}`).toBe(true)
  })

  it('ships no adventure clip, so none is requested', () => {
    expect(GameConfig.backbox.adventureVideoPath).toBe('')
    expect(GameConfig.backbox.adventureImagePath).toBe('')
  })
})
