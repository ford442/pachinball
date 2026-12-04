/**
 * Audio pan follows the active cabinet preset (#577 "Cabinet presets"): a contact at the playfield wall
 * pans to +-1 whichever of the four cabinets is loaded. `CabinetBuilder.loadCabinetPreset` is the one
 * caller of `setPlayfieldPanWidth`; the Playwright audit (tests/visual-audit.spec.ts) loads every
 * preset in the real game, this pins the data and the wiring without a browser.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { panFromPlayfieldX, setPlayfieldPanWidth } from '../src/audio/voice-hit'
import { CLASSIC_CONFIG, NEO_CONFIG, VERTICAL_CONFIG, WIDE_CONFIG } from '../src/cabinet/cabinet-presets'

const PRESETS = [CLASSIC_CONFIG, NEO_CONFIG, VERTICAL_CONFIG, WIDE_CONFIG]

describe('cabinet presets and audio pan width', () => {
  afterEach(() => setPlayfieldPanWidth(28))

  it('every preset has a positive playfield width, and its wall pans to +-1', () => {
    expect(PRESETS.map((p) => p.type)).toEqual(['classic', 'neo', 'vertical', 'wide'])
    for (const preset of PRESETS) {
      expect(preset.playfieldWidth, preset.type).toBeGreaterThan(0)
      setPlayfieldPanWidth(preset.playfieldWidth)
      expect(panFromPlayfieldX(preset.playfieldWidth / 2), `${preset.type} right wall`).toBe(1)
      expect(panFromPlayfieldX(-preset.playfieldWidth / 2), `${preset.type} left wall`).toBe(-1)
      expect(panFromPlayfieldX(preset.playfieldWidth / 4), `${preset.type} quarter`).toBeCloseTo(0.5, 10)
    }
  })

  it('a wider playfield pans less for the same x (the width really is read)', () => {
    setPlayfieldPanWidth(20)
    const narrow = panFromPlayfieldX(5)
    setPlayfieldPanWidth(40)
    expect(panFromPlayfieldX(5)).toBeLessThan(narrow)
  })

  it('CabinetBuilder.loadCabinetPreset feeds the loaded preset into the pan width', () => {
    const src = readFileSync(path.resolve(__dirname, '../src/cabinet/cabinet-builder.ts'), 'utf8')
    expect(src).toMatch(/this\.currentPreset = preset\s+setPlayfieldPanWidth\(preset\.playfieldWidth\)/)
  })
})
