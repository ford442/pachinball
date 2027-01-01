/**
 * Cabinet Reactive Lighting System
 *
 * Premium RGB-style lighting that reacts to game state and events.
 * Supports edge lighting, under-cabinet glow, and screen border effects.
 */

import { Color3 } from '@babylonjs/core/Maths/math.color'
import type { Scene } from '@babylonjs/core/scene'
import type { EventBus } from '../core/event-bus'
import { smoothingFactor } from '../core/smoothing'
import { DisplayState } from '../display/display-types'
import type { BackboxScreenBorder } from '../display/backbox-screen-border'
import type { ScreenBorderAccessibility } from '../display/screen-border-model'
import { PALETTE, color, QualityTier } from '../game-elements/visual-language'

/** A light this system animates. `LightRig` owns it and decides whether the tier shows it. */
export interface CabinetGlow {
  diffuse: Color3
  intensity: number
}

export interface CabinetLightingConfig {
  edgeLight?: CabinetGlow
  underCabinetLight?: CabinetGlow
  /** Light the emissive strip around the backbox glass (needs `screenBorder`). */
  enableScreenBorder: boolean
  /** What the strip frames and the accessibility settings it honours (read live). */
  screenBorder?: {
    width: number
    height: number
    getAccessibility: () => ScreenBorderAccessibility
  }
  /** The machine's `backbox.border`, `#rrggbb`: the strip and the LEDs wear it while the display idles. */
  accent?: string
  qualityTier: QualityTier
}

/**
 * The states below were tuned for four corner lights that most materials never bound. The rig's one
 * edge light reaches all of them, so it runs at half; matched by image (docs/RENDER_BUDGET.md).
 */
const EDGE_GAIN = 0.5

/** How fast the lights ease toward a state's colour and intensity (1/s). */
const COLOR_RATE = 3
const INTENSITY_RATE = 2

interface LightingState {
  currentColor: Color3
  targetColor: Color3
  intensity: number
  targetIntensity: number
  pulsePhase: number
}

export class CabinetLighting {
  private scene: Scene
  private config: CabinetLightingConfig
  private enabled = true

  // Edge lighting
  private readonly edgeLight: CabinetGlow | null
  private edgeLightingState: LightingState = {
    currentColor: new Color3(0.2, 0.3, 0.8),
    targetColor: new Color3(0.2, 0.3, 0.8),
    intensity: 0.5,
    targetIntensity: 0.5,
    pulsePhase: 0,
  }

  // Under-cabinet glow
  private readonly underCabinetLight: CabinetGlow | null
  private underCabinetState: LightingState = {
    currentColor: new Color3(0.8, 0.2, 0.8),
    targetColor: new Color3(0.8, 0.2, 0.8),
    intensity: 0.3,
    targetIntensity: 0.3,
    pulsePhase: 0,
  }

  // Screen border: an emissive frame around the backbox glass
  private screenBorder: BackboxScreenBorder | null = null
  private disposed = false
  private eventUnsubscribers: Array<() => void> = []

  // State tracking
  private currentDisplayState: DisplayState = DisplayState.IDLE
  private eventBurstTime = 0
  private eventBurstDuration = 0.6 // seconds

  private activeRewardBurst: {
    rarity: 'common' | 'rare' | 'legendary'
    durationMs: number
    elapsedMs: number
    color: Color3
  } | null = null

  constructor(scene: Scene, config: CabinetLightingConfig) {
    this.scene = scene
    this.config = config
    this.edgeLight = config.edgeLight ?? null
    this.underCabinetLight = config.underCabinetLight ?? null
    this.initializeLights()
  }

  private initializeLights(): void {
    if (this.config.enableScreenBorder && this.config.screenBorder && this.config.qualityTier !== QualityTier.LOW) {
      this.loadScreenBorder(this.config.screenBorder)
    }

    // Without an accent the lights keep the states' first colours until the first display state.
    if (this.config.accent) this.updateLightingForState()
  }

  /**
   * The strip is its own chunk (the entry chunk's budget is spent). It starts
   * from the display state seen so far; a phase or contact event that arrives
   * before it loads is cosmetic and simply missed.
   */
  private loadScreenBorder(border: NonNullable<CabinetLightingConfig['screenBorder']>): void {
    void import('../display/backbox-screen-border')
      .then(({ BackboxScreenBorder }) => {
        if (this.disposed) return
        this.screenBorder = new BackboxScreenBorder(this.scene, {
          width: border.width,
          height: border.height,
          qualityTier: this.config.qualityTier,
          getAccessibility: border.getAccessibility,
          accent: this.config.accent,
        })
        this.screenBorder.onDisplaySet(this.currentDisplayState)
        this.screenBorder.setEnabled(this.enabled)
      })
      .catch((err: unknown) => {
        console.warn('[CabinetLighting] Screen border chunk failed to load:', err)
      })
  }

  /**
   * Subscribe to game events
   */
  subscribeToEvents(eventBus: EventBus): void {
    this.eventUnsubscribers.push(
      // Display state changes
      eventBus.on('display:set', (state: DisplayState) => {
        this.onDisplayStateChange(state)
      }),

      // Event reactions
      eventBus.on('fever:start', () => this.triggerEventBurst('FEVER')),
      eventBus.on('jackpot:start', () => this.triggerEventBurst('JACKPOT')),
      eventBus.on('adventure:start', () => this.triggerEventBurst('ADVENTURE')),

      // Screen border: the phase comes from the sim-step jackpot clock, contacts from the bumpers.
      eventBus.on('jackpot:phase', ({ phase }) => this.screenBorder?.onJackpotPhase(phase)),
      eventBus.on('jackpot:end', () => this.screenBorder?.onJackpotPhase(0)),
      eventBus.on('bumper:contact', ({ strength }) => this.screenBorder?.onContact(strength)),
    )
  }

  /**
   * Handle display state changes
   */
  private onDisplayStateChange(state: DisplayState): void {
    this.currentDisplayState = state
    this.screenBorder?.onDisplaySet(state)
    this.updateLightingForState()
  }

  /**
   * Update lighting based on current game and display state
   */
  private updateLightingForState(): void {
    let edgeColor = new Color3(0.2, 0.3, 0.8) // Default: blue
    let edgeIntensity = 0.5
    let underColor = new Color3(0.8, 0.2, 0.8)
    let underIntensity = 0.3

    // Color scheme based on display state
    switch (this.currentDisplayState) {
      case DisplayState.IDLE:
        edgeColor = new Color3(0.2, 0.3, 0.8) // Deep blue
        edgeIntensity = 0.4
        underColor = new Color3(0.3, 0.4, 0.9)
        underIntensity = 0.2
        if (this.config.accent) {
          edgeColor = color(this.config.accent)
          underColor = color(this.config.accent)
        }
        break

      case DisplayState.FEVER:
        edgeColor = new Color3(1.0, 0.6, 0.0) // Warm gold/orange
        edgeIntensity = 0.9
        underColor = new Color3(1.0, 0.5, 0.0)
        underIntensity = 0.6
        break

      case DisplayState.JACKPOT:
        edgeColor = color(PALETTE.CYAN) // Bright cyan
        edgeIntensity = 1.0
        underColor = new Color3(0.0, 0.8, 1.0)
        underIntensity = 0.8
        break

      case DisplayState.REACH:
        edgeColor = new Color3(0.9, 0.3, 0.9) // Magenta
        edgeIntensity = 0.7
        underColor = new Color3(0.9, 0.3, 0.9)
        underIntensity = 0.5
        break

      case DisplayState.ADVENTURE:
        edgeColor = color(PALETTE.PURPLE) // Rich purple
        edgeIntensity = 0.8
        underColor = new Color3(0.2, 0.8, 1.0) // Cyan accent
        underIntensity = 0.4
        break

      // Portal and escape keep the default blue scheme set above.
      case DisplayState.ESCAPE:
      case DisplayState.PORTAL_OPEN:
        break
    }

    // Update state targets
    this.edgeLightingState.targetColor = edgeColor
    this.edgeLightingState.targetIntensity = edgeIntensity
    this.underCabinetState.targetColor = underColor
    this.underCabinetState.targetIntensity = underIntensity
  }

  /**
   * Trigger event-based lighting burst
   */
  private triggerEventBurst(event: string): void {
    if (!this.enabled) return

    this.eventBurstTime = 0

    // Bright flash intensity based on event type
    let flashIntensity = 1.5

    if (event === 'JACKPOT') {
      flashIntensity = 1.8
    } else if (event === 'FEVER') {
      flashIntensity = 1.6
    }

    // Boost intensity for burst
    this.edgeLightingState.targetIntensity = Math.max(
      this.edgeLightingState.targetIntensity,
      flashIntensity
    )
  }

  /**
   * Update lighting each frame
   */
  update(dt: number): void {
    if (!this.enabled) return

    this.screenBorder?.update(dt)

    this.updateLightingState(this.edgeLightingState, this.edgeLight, EDGE_GAIN, dt)
    this.updateLightingState(this.underCabinetState, this.underCabinetLight, 1, dt)

    if (this.activeRewardBurst) {
      const b = this.activeRewardBurst
      b.elapsedMs += dt * 1000

      if (b.elapsedMs >= b.durationMs) {
        this.activeRewardBurst = null
        this.updateLightingForState()
      } else {
        const progress = b.elapsedMs / b.durationMs
        const intensityFactor = Math.sin(progress * Math.PI)
        
        let peakIntensity = 1.5
        if (b.rarity === 'rare') peakIntensity = 2.0
        if (b.rarity === 'legendary') peakIntensity = 3.0

        const currentIntensity = intensityFactor * peakIntensity

        if (this.edgeLight) {
          this.edgeLight.diffuse.copyFrom(b.color)
          this.edgeLight.intensity = currentIntensity * EDGE_GAIN
        }
        if (this.underCabinetLight) {
          this.underCabinetLight.diffuse.copyFrom(b.color)
          this.underCabinetLight.intensity = currentIntensity * 0.8
        }
        return // Bypass standard transitions/decay while active
      }
    }

    // Decay event burst
    if (this.eventBurstTime < this.eventBurstDuration) {
      this.eventBurstTime += dt
      // A long frame can step past the end of the burst: a negative alpha would brighten the light.
      const burstAlpha = Math.max(0, 1 - this.eventBurstTime / this.eventBurstDuration)
      const burstIntensity = burstAlpha * 0.3 // Decay intensity

      if (this.edgeLight) {
        this.edgeLight.intensity = Math.max(this.edgeLight.intensity - burstIntensity * EDGE_GAIN * dt, 0)
      }
    }
  }

  /**
   * Update a lighting state with smooth transitions and pulsing
   */
  private updateLightingState(
    state: LightingState,
    light: CabinetGlow | null,
    gain: number,
    dt: number
  ): void {
    // Smooth color transition
    Color3.LerpToRef(state.currentColor, state.targetColor, smoothingFactor(COLOR_RATE, dt), state.currentColor)

    // Smooth intensity transition
    state.intensity += (state.targetIntensity - state.intensity) * smoothingFactor(INTENSITY_RATE, dt)

    // Pulsing animation
    state.pulsePhase += dt * 2 // Adjust speed
    const pulseFactor = Math.sin(state.pulsePhase) * 0.3 + 0.7 // 0.4 to 1.0 range

    if (!light) return
    light.diffuse.copyFrom(state.currentColor)
    light.intensity = state.intensity * pulseFactor * gain
  }

  /**
   * Trigger dynamic event-based cabinet reward burst
   */
  public triggerRewardBurst(rarity: 'common' | 'rare' | 'legendary', durationMs: number): void {
    if (!this.enabled) return

    let burstColor: Color3
    switch (rarity) {
      case 'rare':
        burstColor = new Color3(0.53, 0.0, 1.0) // Purple (#8800ff)
        break
      case 'legendary':
        burstColor = new Color3(1.0, 0.84, 0.0) // Gold (#ffd700)
        break
      case 'common':
      default:
        burstColor = new Color3(0.0, 0.85, 1.0) // Cyan (#00d9ff)
        break
    }

    this.activeRewardBurst = {
      rarity,
      durationMs,
      elapsedMs: 0,
      color: burstColor
    }
  }

  /**
   * Enable/disable all lighting
   */
  setEnabled(enabled: boolean): void {
    this.enabled = enabled
    this.screenBorder?.setEnabled(enabled)
    if (this.edgeLight) this.edgeLight.intensity = enabled ? 0.8 * EDGE_GAIN : 0
    if (this.underCabinetLight) {
      this.underCabinetLight.intensity = enabled ? 0.4 : 0
    }
  }

  /**
   * Dispose resources
   */
  dispose(): void {
    this.disposed = true
    for (const unsubscribe of this.eventUnsubscribers) unsubscribe()
    this.eventUnsubscribers = []
    this.screenBorder?.dispose()
    this.screenBorder = null
  }
}
