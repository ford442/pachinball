import { describe, it, expect, vi, beforeEach } from 'vitest'

import { InputHandler } from '../src/game-elements/input'
import { GameState } from '../src/game-elements/types'

// Minimal KeyboardEvent polyfill for Node test environment
class MockKeyboardEvent {
  code: string
  type: string
  defaultPrevented = false
  constructor(type: string, init: { code: string }) {
    this.type = type
    this.code = init.code
  }
  preventDefault(): void {
    this.defaultPrevented = true
  }
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
(globalThis as any).KeyboardEvent = MockKeyboardEvent

describe('InputHandler', () => {
  let handler: InputHandler
  const callbacks = {
    onFlipperLeft: vi.fn(),
    onFlipperRight: vi.fn(),
    onPlunger: vi.fn(),
    onPlungerChargeUpdate: vi.fn(),
    onPlungerChargeRelease: vi.fn(),
    onNudge: vi.fn(),
    onPause: vi.fn(),
    onReset: vi.fn(),
    onStart: vi.fn(),
    onAdventureToggle: vi.fn(),
    getState: vi.fn().mockReturnValue(GameState.PLAYING),
    getTiltActive: vi.fn().mockReturnValue(false),
    getSimStep: vi.fn().mockReturnValue(0),
  }

  beforeEach(() => {
    vi.clearAllMocks()
    callbacks.getState.mockReturnValue(GameState.PLAYING)
    callbacks.getTiltActive.mockReturnValue(false)
    callbacks.getSimStep.mockReturnValue(0)
    handler = new InputHandler(callbacks, true)
  })

  describe('gamepad on the menu', () => {
    it('Share / Select asks for the machine list once per press, and only there', () => {
      const buttons = Array.from({ length: 16 }, () => ({ pressed: false }))
      const pad = { index: 0, id: 'pad', buttons, axes: [0, 0] }
      vi.stubGlobal('window', new EventTarget())
      vi.stubGlobal('navigator', { getGamepads: () => [pad] })
      const onMachines = vi.fn()
      let state = GameState.MENU
      const menu = new InputHandler({ ...callbacks, onMachines, getState: () => state }, true)
      menu.setupGamepad()
      const connected = Object.assign(new Event('gamepadconnected'), { gamepad: pad })
      window.dispatchEvent(connected)

      menu.pollGamepad()
      buttons[8]!.pressed = true
      menu.pollGamepad()
      menu.pollGamepad()
      expect(onMachines).toHaveBeenCalledTimes(1)
      buttons[8]!.pressed = false
      menu.pollGamepad()
      state = GameState.PLAYING
      buttons[8]!.pressed = true
      menu.pollGamepad()
      expect(onMachines).toHaveBeenCalledTimes(1)
      vi.unstubAllGlobals()
    })
  })

  describe('handleKeyDown', () => {
    it('queues flipperLeft when Digit1 is pressed', () => {
      handler.handleKeyDown(new KeyboardEvent('keydown', { code: 'Digit1' }))
      const frame = handler.processBufferedInputs()
      expect(frame.flipperLeft).toBe(true)
    })

    it('does not queue flipperLeft when KeyZ is pressed (KeyZ is nudge-left)', () => {
      handler.handleKeyDown(new KeyboardEvent('keydown', { code: 'KeyZ' }))
      const frame = handler.processBufferedInputs()
      expect(frame.flipperLeft).toBeNull()
    })

    it('does not queue flippers on Shift (Windows Sticky Keys)', () => {
      handler.handleKeyDown(new KeyboardEvent('keydown', { code: 'ShiftLeft' }))
      handler.handleKeyDown(new KeyboardEvent('keydown', { code: 'ShiftRight' }))
      const frame = handler.processBufferedInputs()
      expect(frame.flipperLeft).toBeNull()
      expect(frame.flipperRight).toBeNull()
    })

    it('queues flipperRight when Digit0 is pressed', () => {
      handler.handleKeyDown(new KeyboardEvent('keydown', { code: 'Digit0' }))
      const frame = handler.processBufferedInputs()
      expect(frame.flipperRight).toBe(true)
    })

    it('does not queue flipperRight when Slash is pressed (Slash is nudge-right)', () => {
      handler.handleKeyDown(new KeyboardEvent('keydown', { code: 'Slash' }))
      const frame = handler.processBufferedInputs()
      expect(frame.flipperRight).toBeNull()
    })

    it('does not queue flipper inputs when tilt is active', () => {
      callbacks.getTiltActive.mockReturnValue(true)
      handler.handleKeyDown(new KeyboardEvent('keydown', { code: 'Digit1' }))
      const frame = handler.processBufferedInputs()
      expect(frame.flipperLeft).toBeNull()
    })

    it('does not queue gameplay inputs when state is MENU', () => {
      callbacks.getState.mockReturnValue(GameState.MENU)
      handler.handleKeyDown(new KeyboardEvent('keydown', { code: 'Digit1' }))
      const frame = handler.processBufferedInputs()
      expect(frame.flipperLeft).toBeNull()
    })

    it('calls onStart when Space is pressed in MENU state', () => {
      callbacks.getState.mockReturnValue(GameState.MENU)
      handler.handleKeyDown(new KeyboardEvent('keydown', { code: 'Space' }))
      expect(callbacks.onStart).toHaveBeenCalledTimes(1)
    })

    it('starts plunger charge after MENU Space hold once PLAYING', () => {
      callbacks.getState.mockReturnValue(GameState.MENU)
      handler.handleKeyDown(new KeyboardEvent('keydown', { code: 'Space' }))
      expect(handler.isPlungerHeld()).toBe(false)

      callbacks.getState.mockReturnValue(GameState.PLAYING)
      handler.updatePlungerCharge()

      expect(handler.isPlungerHeld()).toBe(true)
    })

    it('does not start plunger charge if Space is released before PLAYING', () => {
      callbacks.getState.mockReturnValue(GameState.MENU)
      handler.handleKeyDown(new KeyboardEvent('keydown', { code: 'Space' }))
      handler.handleKeyUp(new KeyboardEvent('keyup', { code: 'Space' }))

      callbacks.getState.mockReturnValue(GameState.PLAYING)
      handler.updatePlungerCharge()

      expect(handler.isPlungerHeld()).toBe(false)
    })

    it('queues nudge with correct direction for KeyZ', () => {
      handler.handleKeyDown(new KeyboardEvent('keydown', { code: 'KeyZ' }))
      const frame = handler.processBufferedInputs()
      expect(frame.nudge).toEqual({ x: -0.6, y: 0, z: 0.3 })
    })

    it('queues nudge with correct direction for Slash', () => {
      handler.handleKeyDown(new KeyboardEvent('keydown', { code: 'Slash' }))
      const frame = handler.processBufferedInputs()
      expect(frame.nudge).toEqual({ x: 0.6, y: 0, z: 0.3 })
    })

    it('queues nudge with correct direction for KeyW', () => {
      handler.handleKeyDown(new KeyboardEvent('keydown', { code: 'KeyW' }))
      const frame = handler.processBufferedInputs()
      expect(frame.nudge).toEqual({ x: 0, y: 0, z: 0.8 })
    })

    it('calls onPause when KeyP is pressed', () => {
      handler.handleKeyDown(new KeyboardEvent('keydown', { code: 'KeyP' }))
      expect(callbacks.onPause).toHaveBeenCalledTimes(1)
    })

    it('calls onReset when KeyR is pressed during PLAYING', () => {
      handler.handleKeyDown(new KeyboardEvent('keydown', { code: 'KeyR' }))
      expect(callbacks.onReset).toHaveBeenCalledTimes(1)
    })

    it('calls onAdventureToggle when KeyH is pressed', () => {
      handler.handleKeyDown(new KeyboardEvent('keydown', { code: 'KeyH' }))
      expect(callbacks.onAdventureToggle).toHaveBeenCalledTimes(1)
    })

    it('re-queues flipperLeft while Digit1 is held', () => {
      handler.handleKeyDown(new KeyboardEvent('keydown', { code: 'Digit1' }))
      handler.processBufferedInputs()
      handler.pollHeldFlipperKeys()
      const frame = handler.processBufferedInputs()
      expect(frame.flipperLeft).toBe(true)
    })
  })

  describe('handleKeyUp', () => {
    it('queues flipperLeft=false when Digit1 is released', () => {
      handler.handleKeyUp(new KeyboardEvent('keyup', { code: 'Digit1' }))
      const frame = handler.processBufferedInputs()
      expect(frame.flipperLeft).toBe(false)
    })

    it('queues flipperRight=false when Digit0 is released', () => {
      handler.handleKeyUp(new KeyboardEvent('keyup', { code: 'Digit0' }))
      const frame = handler.processBufferedInputs()
      expect(frame.flipperRight).toBe(false)
    })

    it('does not queue flipper on KeyZ release (KeyZ is nudge-left)', () => {
      handler.handleKeyUp(new KeyboardEvent('keyup', { code: 'KeyZ' }))
      const frame = handler.processBufferedInputs()
      expect(frame.flipperLeft).toBeNull()
    })

    it('does not queue flipper on Slash release (Slash is nudge-right)', () => {
      handler.handleKeyUp(new KeyboardEvent('keyup', { code: 'Slash' }))
      const frame = handler.processBufferedInputs()
      expect(frame.flipperRight).toBeNull()
    })

    it('does not queue flipper release on Shift', () => {
      handler.handleKeyUp(new KeyboardEvent('keyup', { code: 'ShiftLeft' }))
      handler.handleKeyUp(new KeyboardEvent('keyup', { code: 'ShiftRight' }))
      const frame = handler.processBufferedInputs()
      expect(frame.flipperLeft).toBeNull()
      expect(frame.flipperRight).toBeNull()
    })

    it('queues plunger=true when Enter is released while held', () => {
      // Enter keydown starts plunger charge; Enter keyup releases and queues plunger
      handler.handleKeyDown(new KeyboardEvent('keydown', { code: 'Enter' }))
      handler.handleKeyUp(new KeyboardEvent('keyup', { code: 'Enter' }))
      const frame = handler.processBufferedInputs()
      expect(frame.plunger).toBe(true)
    })

    it('queues plunger=true when NumpadEnter is released while held', () => {
      handler.handleKeyDown(new KeyboardEvent('keydown', { code: 'NumpadEnter' }))
      handler.handleKeyUp(new KeyboardEvent('keyup', { code: 'NumpadEnter' }))
      const frame = handler.processBufferedInputs()
      expect(frame.plunger).toBe(true)
    })

    it('queues plunger=true when Space is released while held', () => {
      handler.handleKeyDown(new KeyboardEvent('keydown', { code: 'Space' }))
      handler.handleKeyUp(new KeyboardEvent('keyup', { code: 'Space' }))
      const frame = handler.processBufferedInputs()
      expect(frame.plunger).toBe(true)
    })

    it('computes plunger charge on release even if no update frame ran', () => {
      // 45 fixed steps × 1/60 s = 750 ms of a 1500 ms max charge.
      callbacks.getSimStep.mockReturnValue(100)
      handler.handleKeyDown(new KeyboardEvent('keydown', { code: 'Enter' }))
      callbacks.getSimStep.mockReturnValue(145)
      handler.handleKeyUp(new KeyboardEvent('keyup', { code: 'Enter' }))

      expect(callbacks.onPlungerChargeRelease).toHaveBeenCalledWith(0.5)
    })

    it('measures charge in fixed steps held, never wall time, and carries it on the frame', () => {
      const nowSpy = vi.spyOn(performance, 'now').mockReturnValue(0)
      callbacks.getSimStep.mockReturnValue(10)
      handler.handleKeyDown(new KeyboardEvent('keydown', { code: 'Space' }))
      nowSpy.mockReturnValue(1_000_000) // a wall-clock jump must not add charge
      handler.updatePlungerCharge()
      expect(handler.getPlungerChargeState().chargeLevel).toBe(0)

      callbacks.getSimStep.mockReturnValue(10 + 30)
      handler.handleKeyUp(new KeyboardEvent('keyup', { code: 'Space' }))
      const frame = handler.processBufferedInputs()
      expect(frame.plungerCharge).toBeCloseTo(30 * (1000 / 60) / 1500, 12)
      expect(frame.plunger).toBe(true)
      nowSpy.mockRestore()
    })

    it('clamps charge to 1 after holding past the max charge time', () => {
      handler.handleKeyDown(new KeyboardEvent('keydown', { code: 'Space' }))
      callbacks.getSimStep.mockReturnValue(10_000)
      handler.handleKeyUp(new KeyboardEvent('keyup', { code: 'Space' }))
      expect(handler.processBufferedInputs().plungerCharge).toBe(1)
    })
  })

  it('cancelPlungerCharge clears held charge and queued launch state', () => {
    handler.handleKeyDown(new KeyboardEvent('keydown', { code: 'Enter' }))

    handler.cancelPlungerCharge()

    expect(handler.isPlungerHeld()).toBe(false)
    expect(handler.getPlungerChargeState().chargeLevel).toBe(0)
    const frame = handler.processBufferedInputs()
    expect(frame.plunger).toBe(false)
    expect(frame.plungerCharge).toBeNull()
    expect(callbacks.onPlungerChargeUpdate).toHaveBeenCalledWith(0)
  })
})
