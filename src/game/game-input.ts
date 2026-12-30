import { GameState } from '../game-elements/types'
import { InputHandler, type InputFrame } from '../game-elements/input'
import type { PhysicsSystem } from '../game-elements/physics'
import { simClockSteps } from '../core/sim-clock'
import { actionsByCode, BINDINGS_CHANGED, loadBindings } from '../controls/bindings'
import type { Scene } from '@babylonjs/core/scene'
export interface InputConfig {
  onFlipperLeft?: (pressed: boolean) => void
  onFlipperRight?: (pressed: boolean) => void
  onPlunger?: () => void
  onPlungerChargeStart?: () => void
  onPlungerChargeRelease?: (chargeLevel: number) => void
  onPlungerChargeUpdate?: (chargeLevel: number) => void
  onNudge?: (direction: { x: number; y: number; z: number }) => void
  onPause?: () => void
  onReset?: () => void
  onStart?: () => void
  onAdventureToggle?: () => void
  onTrackNext?: () => void
  onTrackPrev?: () => void
  onJackpotTrigger?: () => void
  onMachines?: () => void
  onDebugHUD?: () => void
  /** Dev-only: force a slot machine spin (bound to `G` when debug HUD is available). */
  onForceSlotSpin?: () => void
  onMapSwitch?: (mapIndex: number) => void
  onMapCycle?: () => void
  onCabinetCycle?: () => void
  onCameraToggle?: () => void
  onLevelSelectToggle?: () => void
  onLeaderboardToggle?: () => void
  onDynamicModeToggle?: () => void
  onScenarioCycle?: () => void
  onCRTPresetCycle?: () => void
  onPerfMonitorToggle?: () => void
  onFreeMapTestToggle?: () => void
  getState?: () => import('../game-elements/types').GameState
  getTiltActive?: () => boolean
  getAdventureActive?: () => boolean
  /** A dialog has the gamepad: no pad input reaches the game. */
  isSuspended?: () => boolean
}

export interface GamepadConfig {
  deadZone?: number
  vibrationEnabled?: boolean
}

/**
 * GameInputManager - Centralized input handling for the game
 * 
 * Wraps InputHandler and adds additional game-level keyboard shortcuts
 * that are not directly related to physics input (e.g., map switching,
 * cabinet cycling, UI toggles).
 */
export class GameInputManager {
  private inputHandler: InputHandler
  private config: InputConfig

  // Track additional keyboard state for game-level shortcuts
  private gameKeysPressed = new Set<string>()
  /** Removes the listeners that follow the bindings and the window focus. */
  private readonly listeners = new AbortController()
  private keyActions = actionsByCode(loadBindings().keys)

  constructor(_scene: Scene, physics: PhysicsSystem, config: InputConfig = {}) {
    this.config = config

    // Initialize the core InputHandler with all callbacks
    this.inputHandler = new InputHandler(
      {
        onFlipperLeft: (pressed) => this.config.onFlipperLeft?.(pressed),
        onFlipperRight: (pressed) => this.config.onFlipperRight?.(pressed),
        onPlunger: () => this.config.onPlunger?.(),
        onPlungerChargeStart: () => this.config.onPlungerChargeStart?.(),
        onPlungerChargeRelease: (chargeLevel) => this.config.onPlungerChargeRelease?.(chargeLevel),
        onPlungerChargeUpdate: (chargeLevel) => this.config.onPlungerChargeUpdate?.(chargeLevel),
        onNudge: (direction) => this.config.onNudge?.(direction),
        onPause: () => this.config.onPause?.(),
        onReset: () => this.config.onReset?.(),
        onStart: () => this.config.onStart?.(),
        onAdventureToggle: () => this.config.onAdventureToggle?.(),
        onTrackNext: () => this.config.onTrackNext?.(),
        onTrackPrev: () => this.config.onTrackPrev?.(),
        onJackpotTrigger: () => this.config.onJackpotTrigger?.(),
        onMachines: () => this.config.onMachines?.(),
        getState: () => this.config.getState?.() ?? 0,
        getTiltActive: () => this.config.getTiltActive?.() ?? false,
        getAdventureActive: () => this.config.getAdventureActive?.() ?? false,
        // Plunger charge counts fixed physics steps held (#441).
        getSimStep: () => simClockSteps(),
        isSuspended: () => this.config.isSuspended?.() ?? false,
      },
      physics.isReady()
    )

    // Setup additional keyboard listeners for game-level shortcuts
    this.setupGameKeyboardShortcuts()

    // Register core gameplay keyboard input (flippers, plunger, nudge)
    window.addEventListener('keydown', this.inputHandler.handleKeyDown)
    window.addEventListener('keyup', this.inputHandler.handleKeyUp)

    const { signal } = this.listeners
    this.inputHandler.watchBindings(signal)
    window.addEventListener(BINDINGS_CHANGED, () => { this.keyActions = actionsByCode(loadBindings().keys) }, { signal })
    window.addEventListener('blur', () => this.inputHandler.releaseAllKeys(), { signal })
  }

  /**
   * Setup additional keyboard shortcuts that are game-level features
   * (not directly physics-related inputs)
   */
  private setupGameKeyboardShortcuts(): void {
    window.addEventListener('keydown', this.handleGameKeyDown)
  }

  private handleGameKeyDown = (e: KeyboardEvent): void => {
    // Prevent duplicate handling for held keys
    if (this.gameKeysPressed.has(e.code)) return
    this.gameKeysPressed.add(e.code)

    // Ctrl+Shift+M to toggle Free Map Test Mode
    if (e.ctrlKey && e.shiftKey && e.code === 'KeyM') {
      e.preventDefault()
      this.config.onFreeMapTestToggle?.()
      return
    }

    // A key the player bound to a gameplay action is not also a shortcut. The one exception: P is
    // a pause key by default and still toggles the performance monitor.
    const bound = this.keyActions(e.code)
    if (bound.some((action) => action !== 'pause' || e.code !== 'KeyP')) return

    // Get state from config for state-dependent shortcuts
    const gameState = this.config.getState?.()
    const isPlaying = gameState === GameState.PLAYING
    const adventureActive = this.config.getAdventureActive?.() ?? false

    // Dynamic map switching (Digit2-9 → maps 1-8; Digit0/1 are flippers by default)
    if (e.code.startsWith('Digit') && isPlaying) {
      const digit = parseInt(e.code.replace('Digit', ''), 10)
      if (digit >= 2 && digit <= 9) {
        e.preventDefault()
        this.config.onMapSwitch?.(digit - 2)
      }
      return
    }

    // 'M' key to cycle maps
    if (e.code === 'KeyM' && isPlaying) {
      e.preventDefault()
      this.config.onMapCycle?.()
      return
    }

    // 'C' key to toggle camera follow mode
    if (e.code === 'KeyC' && isPlaying && !adventureActive) {
      e.preventDefault()
      this.config.onCameraToggle?.()
      return
    }

    // 'V' key to cycle cabinet presets
    if (e.code === 'KeyV') {
      e.preventDefault()
      this.config.onCabinetCycle?.()
      return
    }

    // 'L' key to toggle level select screen
    if (e.code === 'KeyL') {
      e.preventDefault()
      this.config.onLevelSelectToggle?.()
      return
    }

    // 'B' key to toggle leaderboard
    if (e.code === 'KeyB') {
      e.preventDefault()
      this.config.onLeaderboardToggle?.()
      return
    }

    // 'N' / 'S' scenario overlay — gated behind ?scenarios=1 (mutually exclusive with campaign).
    if (e.code === 'KeyN') {
      e.preventDefault()
      if (new URLSearchParams(window.location.search).get('scenarios') === '1') {
        this.config.onDynamicModeToggle?.()
      }
      return
    }

    if (e.code === 'KeyS') {
      e.preventDefault()
      if (new URLSearchParams(window.location.search).get('scenarios') === '1') {
        this.config.onScenarioCycle?.()
      }
      return
    }

    // 'T' key to cycle CRT presets (modern LCD, retro, story, off)
    if (e.code === 'KeyT') {
      e.preventDefault()
      this.config.onCRTPresetCycle?.()
      return
    }

    // 'P' key to toggle performance monitor
    if (e.code === 'KeyP') {
      e.preventDefault()
      this.config.onPerfMonitorToggle?.()
      return
    }

    // '`' key to toggle debug HUD
    if (e.code === 'Backquote') {
      e.preventDefault()
      this.config.onDebugHUD?.()
      return
    }

    // 'G' key to force a slot spin (dev / debug tooling)
    if (e.code === 'KeyG' && this.config.onForceSlotSpin) {
      e.preventDefault()
      this.config.onForceSlotSpin()
      return
    }
  }

  private handleGameKeyUp = (e: KeyboardEvent): void => {
    this.gameKeysPressed.delete(e.code)
  }

  /**
   * Setup gamepad support with configuration
   */
  setupGamepad(config?: GamepadConfig, signal?: AbortSignal): void {
    this.inputHandler.setupGamepad({
      deadZone: config?.deadZone ?? 0.15,
      vibrationEnabled: config?.vibrationEnabled ?? true,
    }, signal)
  }

  /**
   * Get the gamepad manager from the input handler
   */
  getGamepadManager() {
    return this.inputHandler.getGamepadManager()
  }

  /**
   * Setup touch controls with DOM elements
   */
  setupTouchControls(
    leftBtn: HTMLElement | null,
    rightBtn: HTMLElement | null,
    plungerBtn: HTMLElement | null,
    nudgeBtn: HTMLElement | null,
    signal?: AbortSignal,
  ): void {
    this.inputHandler.setupTouchControls(leftBtn, rightBtn, plungerBtn, nudgeBtn, signal)
  }

  /**
   * Configure plunger charge parameters
   */
  configurePlungerCharge(config: {
    maxChargeTime?: number
    minImpulse?: number
    maxImpulse?: number
  }): void {
    this.inputHandler.configurePlungerCharge(config)
  }

  /**
   * Enable or disable latency tracking
   */
  enableLatencyTracking(enabled: boolean): void {
    this.inputHandler.enableLatencyTracking(enabled)
  }

  /**
   * Update input state - called each frame
   */
  update(): void {
    // Poll gamepad input
    this.inputHandler.pollGamepad()

    // Keep flipper motors active while a flipper key is held
    this.inputHandler.pollHeldFlipperKeys()

    // Update plunger charge if held
    this.inputHandler.updatePlungerCharge()

    // Cleanup key up handlers (since we don't have keyup for game shortcuts)
    window.addEventListener('keyup', this.handleGameKeyUp, { once: true })
  }

  /**
   * Process buffered inputs - called from physics step
   */
  processBufferedInputs(): InputFrame {
    return this.inputHandler.processBufferedInputs()
  }

  /**
   * Get the underlying InputHandler for advanced use
   */
  getInputHandler(): InputHandler {
    return this.inputHandler
  }

  /**
   * Get latency report from input handler
   */
  getLatencyReport() {
    return this.inputHandler.getLatencyReport()
  }

  /**
   * Get last processed input frame
   */
  getLastProcessedFrame(): InputFrame {
    return this.inputHandler.getLastProcessedFrame()
  }

  /**
   * Check if plunger is currently being held/charged
   */
  isPlungerHeld(): boolean {
    return this.inputHandler.isPlungerHeld()
  }

  /**
   * Get current plunger charge state
   */
  getPlungerChargeState() {
    return this.inputHandler.getPlungerChargeState()
  }

  cancelPlungerCharge(): void {
    this.inputHandler.cancelPlungerCharge()
  }

  /**
   * Dispose all input handlers and clean up
   */
  dispose(): void {
    // Remove game-level keyboard listeners
    window.removeEventListener('keydown', this.handleGameKeyDown)
    window.removeEventListener('keyup', this.handleGameKeyUp)

    // Remove core gameplay keyboard listeners
    window.removeEventListener('keydown', this.inputHandler.handleKeyDown)
    window.removeEventListener('keyup', this.inputHandler.handleKeyUp)
    this.listeners.abort()
  }
}
