/**
 * Where the backbox display sits on the cabinet head.
 *
 * Pure numbers, no Babylon: the head box is defined by the preset (or by an authored glTF's
 * `cabinetBackbox` bounds), and the display root is placed against its front face.
 */

import type { CabinetPreset } from './cabinet-types'

/** Rim around the glass: clears the emissive screen border (0.22), then the bezel. */
export const SCREEN_RIM = 0.25
export const BEZEL_THICKNESS = 0.55

/** The front of the machine's head, in world units. The player looks along +Z. */
export interface CabinetHeadFace {
  bottomY: number
  /** Top of the space free for the glass (the underside of the marquee). */
  topY: number
  /** The front face. */
  frontZ: number
}

export interface HeadMountPosition {
  x: number
  y: number
  z: number
}

/** Height of the marquee slab that covers the top of the head (see the procedural builders). */
export function marqueeHeight(preset: Pick<CabinetPreset, 'hasExtendedMarquee'>): number {
  return preset.hasExtendedMarquee ? 4 : 2
}

/** The head every procedural builder makes: its box starts at `sideHeight - 1`. */
export function presetHeadFace(preset: CabinetPreset): CabinetHeadFace {
  return {
    bottomY: preset.sideHeight - 1,
    topY: preset.sideHeight + preset.backboxHeight - marqueeHeight(preset),
    frontZ: preset.backboxZ - preset.backboxDepth,
  }
}

/**
 * The display root stands this far in front of the head: the layer stack reaches 0.4 behind the root
 * and the vertical cabinet's circuit traces 0.6 in front of the face, so neither cuts the other.
 */
const MOUNT_STANDOFF = 1.1

/** Centre the glass in the free space; on a low head, rest its bezel on the bottom edge instead. */
export function headMountPosition(face: CabinetHeadFace, screenHeight: number): HeadMountPosition {
  const resting = face.bottomY + BEZEL_THICKNESS + SCREEN_RIM + screenHeight / 2
  return {
    x: 0,
    y: Math.max((face.bottomY + face.topY) / 2, resting),
    z: face.frontZ - MOUNT_STANDOFF,
  }
}
