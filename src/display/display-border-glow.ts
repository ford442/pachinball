/**
 * Backbox Border Glow
 *
 * Animates the emissive color on the cabinet backbox mesh in sync with
 * DisplayState events. Operates on a cloned material to avoid bleeding
 * emissive animation onto the shared cabinet body material.
 *
 * Quality tier behaviour:
 *   LOW    — not instantiated; zero cost; cabinet material untouched.
 *   MEDIUM — emissive colour animation only; no GlowLayer.
 *   HIGH   — emissive colour animation + GlowLayer (half-res blur pass).
 *
 * Accessibility:
 *   - Strobe frequency is capped to `AccessibilityConfig.flashFrequencyMax`
 *     (default 2 Hz; seizure-safety cap enforced by the accessibility system).
 *   - GlowLayer and jackpot strobe are disabled when `reducedMotion` is true.
 *   - Photosensitive mode turns off the jackpot strobe and the REACH / FEVER
 *     pulses too: the border holds a steady colour per state.
 */

import { GlowLayer } from '@babylonjs/core/Layers/glowLayer'
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial'
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial'
import { Color3 } from '@babylonjs/core/Maths/math.color'
import type { Mesh } from '@babylonjs/core/Meshes/mesh'
import type { Scene } from '@babylonjs/core/scene'
import { DisplayState } from './display-types'
import { smoothingFactor } from '../core/smoothing'
import { QualityTier, PALETTE, INTENSITY, emissive, STATE_COLORS } from '../game-elements/visual-language'
import { type AccessibilityConfig, DEFAULT_ACCESSIBILITY } from '../game-elements/accessibility-config'
import type { EffectsSystem } from '../effects/effects-core'

/** Emissive colour targets per DisplayState string value, using the Visual Language System */
const BORDER_STATE_COLORS: Record<string, Color3> = {
  idle:        new Color3(0.15, 0.15, 0.18),         // dim neutral (no exact PALETTE match)
  reach:       emissive(PALETTE.ALERT, INTENSITY.HIGH),
  fever:       emissive(PALETTE.GOLD, INTENSITY.HIGH),
  jackpot:     Color3.White(),                         // strobe base — white flash
  adventure:   emissive(PALETTE.PURPLE, INTENSITY.ACTIVE),
  portal_open: emissive(PALETTE.CYAN, INTENSITY.BURST), // wormhole cyan burst
  escape:      emissive(PALETTE.ALERT, INTENSITY.HIGH),  // urgent orange-red
}

/** Cyan settle colour after jackpot strobe — uses the Visual Language System */
const JACKPOT_SETTLE: Color3 = emissive(PALETTE.CYAN, INTENSITY.HIGH)

/**
 * Shared emissive-colour interface covering both StandardMaterial and
 * PBRMaterial — both expose `emissiveColor: Color3` and a `.clone()` method.
 */
type EmissiveMaterial = (StandardMaterial | PBRMaterial) & {
  emissiveColor: Color3
  clone(name: string): EmissiveMaterial
  dispose(): void
}

export class BackboxBorderGlow {
  private _ownedMaterial: EmissiveMaterial | null = null
  private _glowLayer: GlowLayer | null = null
  private _targetColor: Color3 = Color3.Black()
  private _currentColor: Color3 = Color3.Black()
  private _lerpSpeed: number = 2.5
  private _strobeActive: boolean = false
  private _strobeTimer: number = 0
  private readonly _strobePhases: number = 6  // 6 half-cycles = 3 flashes
  private _pulseTime: number = 0
  /** Current display state — used for pulse decisions without fragile RGB comparisons */
  private _displayState: DisplayState = DisplayState.IDLE
  /** Half-period in seconds for jackpot strobe, capped to accessibility limit */
  private _strobeHalfPeriod: number = 0.25  // 2 Hz default (safety cap)
  /** Whether jackpot strobe is suppressed by accessibility settings */
  private _strobeDisabled: boolean = false
  /** Photosensitive mode or reduced motion: no REACH / FEVER pulse either. */
  private _pulseDisabled: boolean = false

  // Fresnel rim support
  private _backboxMesh: Mesh | null = null
  private _effectsSystem: EffectsSystem | null = null
  /** Pre-allocated Color3 for the FEVER rim colour (no per-frame allocation). */
  private readonly _feverRimColor: Color3 = Color3.FromHexString(STATE_COLORS.FEVER)

  constructor(
    backboxMesh: Mesh | null,
    scene: Scene,
    qualityTier: QualityTier,
    accessibility: AccessibilityConfig = DEFAULT_ACCESSIBILITY,
  ) {
    if (qualityTier === QualityTier.LOW || !backboxMesh) return

    // Store for fresnel rim integration (used in onDisplaySet if EffectsSystem is set)
    this._backboxMesh = backboxMesh

    const sourceMat = backboxMesh.material
    if (!sourceMat) return
    if (
      !(sourceMat instanceof StandardMaterial) &&
      !(sourceMat instanceof PBRMaterial)
    ) return

    // Clone to avoid bleeding emissive animation onto the shared cabinet body
    // material. This class owns the cloned material and disposes it in dispose().
    const clonedMat = sourceMat.clone('backboxGlowMat')
    // The cabinet bodies draw their bump / metallic maps into DynamicTextures. A clone of one is blank and never
    // becomes ready, so the whole head was left undrawn: share the source's texture instead.
    if (sourceMat.bumpTexture && clonedMat.bumpTexture !== sourceMat.bumpTexture) {
      clonedMat.bumpTexture?.dispose()
      clonedMat.bumpTexture = sourceMat.bumpTexture
    }
    if (sourceMat instanceof PBRMaterial && clonedMat instanceof PBRMaterial && sourceMat.metallicTexture) {
      if (clonedMat.metallicTexture !== sourceMat.metallicTexture) clonedMat.metallicTexture?.dispose()
      clonedMat.metallicTexture = sourceMat.metallicTexture
    }
    clonedMat.emissiveColor = Color3.Black()
    backboxMesh.material = clonedMat
    this._ownedMaterial = clonedMat

    // Compute strobe half-period capped to accessibility flash frequency limit.
    // flashFrequencyMax is in Hz (full cycles); one half-cycle = 1 / (2 * Hz).
    const maxHz = accessibility.flashFrequencyMax
    this._strobeHalfPeriod = 1 / (2 * Math.max(maxHz, 0.1))
    // Disable strobe entirely under reduced-motion preferences or photosensitive mode.
    this._pulseDisabled = accessibility.reducedMotion || accessibility.photosensitiveMode === true
    this._strobeDisabled = this._pulseDisabled

    // GlowLayer only on HIGH tier and when reduced motion is not requested.
    if (qualityTier === QualityTier.HIGH && !accessibility.reducedMotion) {
      this._glowLayer = new GlowLayer('backboxBorderGlow', scene, {
        mainTextureRatio: 0.5,
        blurKernelSize: 32,
      })
      this._glowLayer.intensity = 0.8
      this._glowLayer.addIncludedOnlyMesh(backboxMesh)
    }
  }

  /** Wire an EffectsSystem to enable the fresnel rim effect during FEVER. */
  setEffectsSystem(effects: EffectsSystem): void {
    this._effectsSystem = effects
  }

  /** Notify of a new DisplayState. Call whenever the display state changes. */
  onDisplaySet(state: DisplayState): void {
    const wasFever = this._displayState === DisplayState.FEVER
    const willBeFever = state === DisplayState.FEVER

    this._displayState = state
    const col = BORDER_STATE_COLORS[state] ?? Color3.Black()
    this._targetColor = col.clone()
    this._strobeActive = !this._strobeDisabled && state === DisplayState.JACKPOT
    this._strobeTimer = 0
    this._pulseTime = 0
    this._lerpSpeed = this._strobeActive ? 12.0 : 2.5

    // Fresnel rim: enable on entering FEVER, disable on leaving FEVER
    if (this._effectsSystem && this._backboxMesh) {
      if (willBeFever && !wasFever) {
        this._effectsSystem.setFresnelRimEffect(
          this._backboxMesh,
          this._feverRimColor,
          INTENSITY.HIGH,
        )
      } else if (!willBeFever && wasFever) {
        this._effectsSystem.clearFresnelRimEffect(this._backboxMesh)
      }
    }
  }

  /** Call once per frame with the elapsed time in seconds. */
  update(dt: number): void {
    if (!this._ownedMaterial) return
    this._pulseTime += dt

    if (this._strobeActive) {
      this._strobeTimer += dt
      const phase = Math.floor(this._strobeTimer / this._strobeHalfPeriod)
      this._ownedMaterial.emissiveColor =
        phase % 2 === 0 ? Color3.White() : Color3.Black()
      if (phase >= this._strobePhases) {
        this._strobeActive = false
        this._targetColor = JACKPOT_SETTLE.clone()
        this._currentColor = Color3.Black()
      }
      return
    }

    // Pulse on REACH and FEVER states — compared via stored state string, not RGB values
    const isReach = this._displayState === DisplayState.REACH
    const isFever = this._displayState === DisplayState.FEVER
    let intensityScale = 1.0
    if (!this._pulseDisabled) {
      if (isReach) intensityScale = 0.5 + 0.5 * Math.sin(this._pulseTime * Math.PI * 4)  // 2 Hz
      if (isFever) intensityScale = 0.8 + 0.2 * Math.sin(this._pulseTime * Math.PI * 8)  // 4 Hz
    }

    Color3.LerpToRef(
      this._currentColor,
      this._targetColor,
      smoothingFactor(this._lerpSpeed, dt),
      this._currentColor,
    )
    this._ownedMaterial.emissiveColor = this._currentColor.scale(intensityScale)
  }

  /** Dispose GlowLayer and owned material clone. */
  dispose(): void {
    // Clear rim before disposal so the plugin is cleanly disabled
    if (this._effectsSystem && this._backboxMesh) {
      this._effectsSystem.clearFresnelRimEffect(this._backboxMesh)
    }
    this._glowLayer?.dispose()
    this._glowLayer = null
    this._ownedMaterial?.dispose()  // class owns this clone — must dispose explicitly
    this._ownedMaterial = null
  }
}
