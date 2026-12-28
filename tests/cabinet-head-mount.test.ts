/** The backbox glass sits on the front face of the cabinet head, inside its outline, on every preset. */
import { describe, expect, it } from 'vitest'
import {
  BEZEL_THICKNESS,
  SCREEN_RIM,
  headMountPosition,
  presetHeadFace,
} from '../src/cabinet/cabinet-head-mount'
import { CLASSIC_CONFIG, NEO_CONFIG, VERTICAL_CONFIG, WIDE_CONFIG } from '../src/cabinet/cabinet-presets'
import { DEFAULT_DISPLAY_CONFIG } from '../src/display/display-types'
import { DISPLAY_LAYER_Z } from '../src/display/display-layer-depth'

const { width, height } = DEFAULT_DISPLAY_CONFIG

describe('backbox display mount', () => {
  it.each([CLASSIC_CONFIG, NEO_CONFIG, VERTICAL_CONFIG, WIDE_CONFIG].map((p) => [p.type, p] as const))(
    '%s: the glass fits the head and clears the marquee and the side panels',
    (_type, preset) => {
      const face = presetHeadFace(preset)
      const mount = headMountPosition(face, height)
      const rim = SCREEN_RIM + BEZEL_THICKNESS
      expect(mount.y - height / 2 - rim).toBeGreaterThanOrEqual(face.bottomY - 1e-9)
      expect(mount.y + height / 2).toBeLessThanOrEqual(face.topY)
      expect(width / 2 + rim).toBeLessThanOrEqual((preset.width + 2) / 2)
      // Above the shell (its panels end at sideHeight - 2), not inside it.
      expect(mount.y - height / 2).toBeGreaterThan(preset.sideHeight - 2)
    },
  )

  it('keeps the whole layer stack in front of the head', () => {
    const face = presetHeadFace(CLASSIC_CONFIG)
    const mount = headMountPosition(face, height)
    expect(mount.z + Math.max(...Object.values(DISPLAY_LAYER_Z))).toBeLessThan(face.frontZ)
  })
})
