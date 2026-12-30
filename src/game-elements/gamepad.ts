/**
 * Gamepad API Support for Pachinball
 * 
 * Provides Xbox/PlayStation controller support for pinball controls:
 * - Buttons come from the player's bindings (`controls/actions.ts` has the defaults)
 * - Nudge: also the left analog stick, with a dead zone
 * - Haptic feedback via vibration actuators
 */

import type { Action, ActionMap } from '../controls/actions'
import { DEFAULT_BINDINGS } from '../controls/actions'

export interface GamepadConfig {
  /** Dead zone for analog sticks (0.0 to 1.0) */
  deadZone: number
  /** Enable vibration feedback */
  vibrationEnabled: boolean
}

export interface GamepadState {
  /** Whether any button bound to the action is down. */
  actions: Readonly<Record<Action, boolean>>
  /** Share / Select: opens the machine picker from the menu */
  menu: boolean
  /** Nudge X axis (-1 to 1) */
  nudgeX: number
  /** Nudge Y axis (-1 to 1) */
  nudgeY: number
  /** Whether a gamepad is connected */
  connected: boolean
}

/** Share / Select in the standard mapping. */
const BACK_BUTTON = 8

function readActions(bindings: ActionMap, buttons: ReadonlyArray<{ pressed: boolean } | undefined>): Record<Action, boolean> {
  return Object.fromEntries(Object.entries(bindings).map(([action, codes]) =>
    [action, codes.some((code) => buttons[Number(code.slice(3))]?.pressed ?? false)])) as Record<Action, boolean>
}

/**
 * Manages Gamepad API input for pinball controls
 */
export class GamepadManager {
  private gamepadIndex: number | null = null
  private bindings: ActionMap = DEFAULT_BINDINGS.pad
  private previousState: GamepadState = {
    actions: readActions(DEFAULT_BINDINGS.pad, []),
    menu: false,
    nudgeX: 0,
    nudgeY: 0,
    connected: false
  }
  private config: GamepadConfig

  /** @param signal Aborting removes the window listeners this manager installs. */
  constructor(config: GamepadConfig = { deadZone: 0.15, vibrationEnabled: true }, signal?: AbortSignal) {
    this.config = config

    // Listen for gamepad connection events
    window.addEventListener('gamepadconnected', (e) => {
      console.log('[Gamepad] Connected:', e.gamepad.id)
      this.gamepadIndex = e.gamepad.index
      this.previousState.connected = true
    }, { signal })

    window.addEventListener('gamepaddisconnected', (e) => {
      if (this.gamepadIndex === e.gamepad.index) {
        console.log('[Gamepad] Disconnected')
        this.gamepadIndex = null
        this.previousState.connected = false
      }
    }, { signal })
  }

  /**
   * Poll the current gamepad state
   * Call this each frame to get updated input state
   */
  poll(): GamepadState {
    if (this.gamepadIndex === null) {
      return { ...this.previousState, connected: false }
    }

    const gamepad = navigator.getGamepads()[this.gamepadIndex]
    if (!gamepad) {
      this.gamepadIndex = null
      return { ...this.previousState, connected: false }
    }

    // Analog nudge (left stick)
    let nudgeX = gamepad.axes[0] ?? 0
    let nudgeY = gamepad.axes[1] ?? 0

    // Apply dead zone
    if (Math.abs(nudgeX) < this.config.deadZone) nudgeX = 0
    if (Math.abs(nudgeY) < this.config.deadZone) nudgeY = 0

    const newState: GamepadState = {
      actions: readActions(this.bindings, gamepad.buttons),
      menu: gamepad.buttons[BACK_BUTTON]?.pressed ?? false,
      nudgeX,
      nudgeY,
      connected: true
    }

    this.previousState = newState
    return newState
  }

  /** The buttons the player bound (`controls/bindings.ts`). */
  setBindings(bindings: ActionMap): void {
    this.bindings = bindings
  }

  /**
   * Vibration feedback (if supported by gamepad)
   * @param lowFreq - Low frequency rumble strength (0-255)
   * @param highFreq - High frequency rumble strength (0-255)
   * @param duration - Duration in milliseconds
   */
  vibrate(lowFreq: number, highFreq: number, duration: number): void {
    if (!this.config.vibrationEnabled) return
    if (this.gamepadIndex === null) return

    const gamepad = navigator.getGamepads()[this.gamepadIndex]
    if (!gamepad?.vibrationActuator) return

    // Clamp values to valid range
    const weakMag = Math.max(0, Math.min(highFreq / 255, 1))
    const strongMag = Math.max(0, Math.min(lowFreq / 255, 1))

    gamepad.vibrationActuator.playEffect('dual-rumble', {
      startDelay: 0,
      duration: duration,
      weakMagnitude: weakMag,
      strongMagnitude: strongMag
    }).catch(() => {
      // Ignore vibration errors (some controllers don't support it well)
    })
  }

  /**
   * Haptic feedback for flipper activation
   * Short high-frequency burst
   */
  flipperFeedback(): void {
    this.vibrate(0, 180, 50)
  }

  /**
   * Haptic feedback for bumper hits
   * Low frequency thud based on intensity
   * @param intensity - Hit intensity (0-1)
   */
  bumperFeedback(intensity: number): void {
    const low = Math.min(intensity * 2 * 255, 255)
    this.vibrate(low, 50, 100)
  }

  /**
   * Haptic feedback for ball launch
   * Medium burst with mixed frequencies
   */
  plungerFeedback(): void {
    this.vibrate(150, 100, 80)
  }

  /**
   * Haptic feedback for nudge
   * Short sharp pulse
   */
  nudgeFeedback(): void {
    this.vibrate(100, 100, 40)
  }

  /**
   * Check if a gamepad is currently connected
   */
  isConnected(): boolean {
    return this.gamepadIndex !== null
  }

  /**
   * Get the connected gamepad ID (if any)
   */
  getGamepadId(): string | null {
    if (this.gamepadIndex === null) return null
    const gamepad = navigator.getGamepads()[this.gamepadIndex]
    return gamepad?.id ?? null
  }

  /**
   * Update configuration at runtime
   */
  setConfig(config: Partial<GamepadConfig>): void {
    this.config = { ...this.config, ...config }
  }

  /**
   * Get current configuration
   */
  getConfig(): GamepadConfig {
    return { ...this.config }
  }
}
