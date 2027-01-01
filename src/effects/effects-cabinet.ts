import { createStandardMaterial } from '../materials/material-basic'
import type { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial'
import { Color3 } from '@babylonjs/core/Maths/math.color'
import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder'
import { Scene } from '@babylonjs/core/scene'
import type { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial'
import type { CabinetLight } from '../game-elements/types'
import { PALETTE, INTENSITY, STATE_COLORS, emissive, pulse, lerpColor } from '../game-elements/visual-language'
import type { AccessibilityConfig } from '../game-elements/accessibility-config'
import { smoothingFactor } from '../core/smoothing'

/** How fast the LED strips ease toward their colour, and toward the slot machine's (1/s). */
const STRIP_RATE = 10
const SLOT_STRIP_RATE = 15
/** The mode, hit-flash and slot timers still count frames, as 60 fps ones. */
const TIMER_FRAME = 0.016

export type CabinetState = {
  cabinetLights: CabinetLight[]
  decorativeLights: (StandardMaterial | PBRMaterial)[]
  currentCabinetColor: string
  lightingMode: 'normal' | 'hit' | 'fever' | 'reach'
  lightingTimer: number
  hitFlashIntensity: number
  isJackpotActive: boolean
  jackpotPhase: number
  isSolidGoldPulseActive: boolean
  solidGoldPulseTimer: number
  slotLightMode: 'idle' | 'spin' | 'stop' | 'win' | 'jackpot'
  slotLightTimer: number
  accessibility: AccessibilityConfig
  scene: Scene
}

export function createCabinetLighting(scene: Scene, cabinetLights: CabinetLight[], currentCabinetColor: string): void {
  const baseColor = currentCabinetColor
  const accentColor = lerpColor(baseColor, PALETTE.WHITE, 0.3).toHexString()

  const stripConfigs = [
    {
      pos: new Vector3(-12.5, 1.5, 5),
      size: { width: 0.2, height: 2.5, depth: 32 },
      color: baseColor,
      intensity: INTENSITY.NORMAL,
    },
    {
      pos: new Vector3(13.5, 1.5, 5),
      size: { width: 0.2, height: 2.5, depth: 32 },
      color: baseColor,
      intensity: INTENSITY.NORMAL,
    },
    // A rail across the back. It was 32 deep: a sheet over the whole table that hazed it (#672).
    {
      pos: new Vector3(0.75, 5.5, 21),
      size: { width: 26, height: 0.2, depth: 0.2 },
      color: accentColor,
      intensity: INTENSITY.AMBIENT,
    },
    {
      pos: new Vector3(-12.5, -1, 5),
      size: { width: 0.3, height: 0.1, depth: 32 },
      color: accentColor,
      intensity: INTENSITY.AMBIENT,
    },
    {
      pos: new Vector3(13.5, -1, 5),
      size: { width: 0.3, height: 0.1, depth: 32 },
      color: accentColor,
      intensity: INTENSITY.AMBIENT,
    },
    {
      pos: new Vector3(0, 8, 28),
      size: { width: 28, height: 0.15, depth: 0.15 },
      color: baseColor,
      intensity: INTENSITY.NORMAL,
    },
    {
      pos: new Vector3(0, 8, 22),
      size: { width: 28, height: 0.15, depth: 0.15 },
      color: accentColor,
      intensity: INTENSITY.AMBIENT,
    },
  ]

  stripConfigs.forEach((config, idx) => {
    const strip = MeshBuilder.CreateBox(
      `ledStrip${idx}`,
      { width: config.size.width, height: config.size.height, depth: config.size.depth },
      scene
    )
    strip.position.copyFrom(config.pos)

    const mat = createStandardMaterial(scene, `ledStripMat${idx}`)
    mat.emissiveColor = emissive(config.color, config.intensity)
    mat.alpha = Math.min(0.8, config.intensity)
    strip.material = mat

    cabinetLights.push({ mesh: strip, material: mat })
  })
}

export function updateCabinetLighting(state: CabinetState, dt: number): void {
  const { cabinetLights, decorativeLights, accessibility } = state
  const time = performance.now() * 0.001

  if (state.isJackpotActive) {
    // updateJackpotSequence is intentionally left to caller to manage timers and phases
  } else if (state.isSolidGoldPulseActive) {
    // handled elsewhere (bloom/time)
  } else if (state.lightingTimer > 0) {
    state.lightingTimer -= TIMER_FRAME
    if (state.lightingTimer <= 0) {
      state.lightingMode = 'normal'
    }
  }

  const ease = smoothingFactor(STRIP_RATE, dt)
  cabinetLights.forEach((light, idx) => {
    let targetColor: Color3

    if (state.isJackpotActive) {
      // Photosensitive mode and reduced motion hold each phase at its end state: no 4 Hz / strobe pulse.
      const steady = accessibility.photosensitiveMode === true || accessibility.reducedMotion
      if (state.jackpotPhase === 1) {
        const p = steady ? 1 : pulse(time, 4, 0.2, 1.0)
        targetColor = emissive(STATE_COLORS.REACH, p * INTENSITY.FLASH)
      } else if (state.jackpotPhase === 2) {
        const flashFreq = accessibility.flashFrequencyMax
        const strobe = steady ? 1 : (Math.sin(time * Math.PI * 2 * flashFreq) + 1) * 0.5
        targetColor = emissive(PALETTE.GOLD, strobe * INTENSITY.BURST)
      } else if (steady) {
        targetColor = emissive(PALETTE.GOLD, INTENSITY.HIGH)
      } else {
        const hue = (time * 0.5 + idx * 0.1) % 1
        targetColor = Color3.FromHSV(hue * 360, 1.0, 1.0).scale(INTENSITY.HIGH)
      }
    } else if (state.isSolidGoldPulseActive) {
      const progress = state.solidGoldPulseTimer / 1.5
      const fade = 1 - progress
      const goldColor = emissive(PALETTE.GOLD, INTENSITY.HIGH * fade)
      const magentaColor = emissive(PALETTE.MAGENTA, INTENSITY.HIGH * fade * 0.6)
      targetColor = Color3.Lerp(goldColor, magentaColor, Math.sin(progress * Math.PI))
    } else {
      switch (state.lightingMode) {
        case 'hit': {
          state.hitFlashIntensity = Math.max(0, state.hitFlashIntensity - TIMER_FRAME * 5)
          const flashBoost = 1 + state.hitFlashIntensity * 2
          const flashColor = lerpColor(state.currentCabinetColor, PALETTE.WHITE, 0.5).toHexString()
          targetColor = emissive(flashColor, INTENSITY.FLASH * flashBoost)
          break
        }
        case 'reach':
          targetColor = emissive(STATE_COLORS.REACH, pulse(time, 2, 0.3, INTENSITY.HIGH))
          break
        case 'fever': {
          const hue = (time * 2 + idx * 0.3) % 1
          targetColor = Color3.FromHSV(hue * 360, 0.8, 1.0)
          break
        }
        case 'normal':
        default: {
          const breath = pulse(time, 0.7, INTENSITY.AMBIENT, INTENSITY.NORMAL)
          targetColor = emissive(state.currentCabinetColor, breath)
          break
        }
      }
    }

    Color3.LerpToRef(light.material.emissiveColor, targetColor, ease, light.material.emissiveColor)
  })

  decorativeLights.forEach((mat) => {
    if (state.isJackpotActive) {
      if (state.jackpotPhase === 3 && (accessibility.photosensitiveMode === true || accessibility.reducedMotion)) {
        mat.emissiveColor = emissive(PALETTE.GOLD, INTENSITY.HIGH)
      } else if (state.jackpotPhase === 3) {
        const hue = (time * 2) % 1
        mat.emissiveColor = Color3.FromHSV(hue * 360, 1.0, INTENSITY.HIGH)
      } else {
        mat.emissiveColor = emissive(STATE_COLORS.REACH, INTENSITY.HIGH)
      }
    } else if (state.isSolidGoldPulseActive) {
      const progress = state.solidGoldPulseTimer / 1.5
      const fade = 1 - progress
      mat.emissiveColor = emissive(PALETTE.GOLD, INTENSITY.HIGH * fade)
    } else if (state.lightingMode === 'fever') {
      mat.emissiveColor = emissive(PALETTE.GOLD, pulse(time, 2, INTENSITY.NORMAL, INTENSITY.HIGH))
    } else if (state.lightingMode === 'reach') {
      mat.emissiveColor = emissive(STATE_COLORS.REACH, pulse(time, 5, 0.3, INTENSITY.HIGH))
    } else {
      mat.emissiveColor = emissive(PALETTE.MAGENTA, INTENSITY.AMBIENT)
    }
  })
}

export function updateSlotLighting(state: CabinetState, dt: number): void {
  if (state.slotLightMode === 'idle') return

  state.slotLightTimer += TIMER_FRAME
  const time = performance.now() * 0.001
  const ease = smoothingFactor(SLOT_STRIP_RATE, dt)

  state.cabinetLights.forEach((light, idx) => {
    let targetColor: Color3

    switch (state.slotLightMode) {
      case 'spin': {
        const hue = (time * 5 + idx * 0.3) % 1
        targetColor = Color3.FromHSV(hue * 360, 1.0, 1.0)
        break
      }

      case 'stop': {
        const flashFreq = Math.min(5, state.accessibility.flashFrequencyMax * 2.5)
        const flash = Math.sin(time * Math.PI * 2 * flashFreq) > 0
        targetColor = flash ? Color3.White() : emissive(PALETTE.GOLD, INTENSITY.AMBIENT)
        break
      }

      case 'win':
        targetColor = emissive(PALETTE.GOLD, pulse(time, 3, INTENSITY.NORMAL, INTENSITY.HIGH))
        break

      case 'jackpot': {
        const jackpotHue = (time * 10 + idx * 0.2) % 1
        targetColor = Color3.FromHSV(jackpotHue * 360, 1.0, 1.0)
        break
      }

      default:
        targetColor = emissive(PALETTE.CYAN, INTENSITY.NORMAL)
    }

    Color3.LerpToRef(light.material.emissiveColor, targetColor, ease, light.material.emissiveColor)
  })
}

// Helper used by EffectsSystem to pick transition flash color
export function getTransitionColor(state: 'normal' | 'hit' | 'fever' | 'reach'): Color3 {
  switch (state) {
    case 'hit':
      return emissive(PALETTE.WHITE, INTENSITY.FLASH)
    case 'reach':
      return emissive(STATE_COLORS.REACH, INTENSITY.HIGH)
    case 'fever':
      return emissive(STATE_COLORS.FEVER, INTENSITY.HIGH)
    case 'normal':
    default:
      return emissive(PALETTE.CYAN, INTENSITY.NORMAL)
  }
}
