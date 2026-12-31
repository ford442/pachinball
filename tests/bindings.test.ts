/**
 * The action map (#659): defaults, stored overrides, profile round-trip, and the proof that tapes
 * record actions, not keys: rebinding changes which key is pressed, never what is recorded.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ACTIONS, DEFAULT_BINDINGS, isReservedKey } from '../src/controls/actions'
import { actionsByCode, loadBindings, resetBindings, resolveBindings, saveBinding } from '../src/controls/bindings'
import { buildControlsHint } from '../src/controls/controls-hint'
import { isKeyPosition, keyLabel, padLabel } from '../src/controls/key-labels'
import { InputHandler } from '../src/game-elements/input'
import { GameState } from '../src/game-elements/types'
import { exportProfile, importProfile } from '../src/profile/profile-file'
import { ProfileStore } from '../src/profile/profile-store'
import { ReplayRecorder } from '../src/replay/replay-recorder'

let data: Map<string, string>

beforeEach(() => {
  data = new Map()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  })
  vi.stubGlobal('window', new EventTarget())
})
afterEach(() => vi.unstubAllGlobals())

const store = () => new ProfileStore({ backend: null })

describe('defaults', () => {
  it('keep 1 / 0 and add the arrows and A / D', () => {
    expect(DEFAULT_BINDINGS.keys.flipperLeft).toEqual(['Digit1', 'ArrowLeft', 'KeyA'])
    expect(DEFAULT_BINDINGS.keys.flipperRight).toEqual(['Digit0', 'ArrowRight', 'KeyD'])
  })

  it('never bind Shift, and give no key two actions', () => {
    const keys = ACTIONS.flatMap((action) => DEFAULT_BINDINGS.keys[action])
    expect(keys.filter((code) => code.startsWith('Shift'))).toEqual([])
    expect(new Set(keys).size).toBe(keys.length)
    const pad = ACTIONS.flatMap((action) => DEFAULT_BINDINGS.pad[action])
    expect(new Set(pad).size).toBe(pad.length)
  })
})

describe('stored bindings', () => {
  it('store only what was changed, and reset to the defaults', () => {
    const s = store()
    saveBinding('keys', 'flipperLeft', ['KeyQ'], s)
    saveBinding('pad', 'plunge', ['Pad0'], s)
    expect(s.get('keyBindings')).toEqual({ flipperLeft: ['KeyQ'], plungePad: ['Pad0'] })
    expect(loadBindings(s).keys.flipperRight).toEqual(DEFAULT_BINDINGS.keys.flipperRight)
    expect(loadBindings(s).keys.flipperLeft).toEqual(['KeyQ'])
    expect(loadBindings(s).pad.plunge).toEqual(['Pad0'])
    resetBindings(s)
    expect(loadBindings(s)).toEqual(resolveBindings(null))
  })

  it('drop reserved keys an imported file may carry, and keep Escape on pause', () => {
    const bindings = resolveBindings({
      flipperLeft: ['ShiftLeft', 'KeyZ', 'Escape', 'Tab', 'KeyZ'],
      flipperLeftPad: ['Pad8', 'KeyA', 'Pad2'],
      pause: ['KeyO'],
    })
    expect(bindings.keys.flipperLeft).toEqual(['KeyZ'])
    expect(bindings.pad.flipperLeft).toEqual(['Pad2'])
    expect(bindings.keys.pause).toEqual(['KeyO', 'Escape'])
    for (const code of ['ShiftRight', 'ControlLeft', 'AltRight', 'MetaLeft', 'F5']) {
      expect(isReservedKey(code, 'flipperLeft')).toBe(true)
    }
    expect(isReservedKey('KeyF', 'flipperLeft')).toBe(false)
  })

  it('round-trip through profile export / import', async () => {
    const s = store()
    saveBinding('keys', 'nudgeUp', ['KeyI'], s)
    saveBinding('pad', 'flipperRight', ['Pad7'], s)
    const text = await exportProfile(s)
    data.clear()
    const other = store()
    expect((await importProfile(text, other)).ok).toBe(true)
    expect(loadBindings(other).keys.nudgeUp).toEqual(['KeyI'])
    expect(loadBindings(other).pad.flipperRight).toEqual(['Pad7'])
  })

  it('map a code to every action it drives', () => {
    const actions = actionsByCode(resolveBindings({ plunge: ['KeyA'] }).keys)
    expect(actions('KeyA')).toEqual(['flipperLeft', 'plunge'])
    expect(actions('KeyX')).toEqual([])
  })
})

describe('labels and hints', () => {
  it('use the layout map, and US names without one', () => {
    const azerty = new Map([['KeyA', 'q'], ['Digit1', '&']])
    expect(keyLabel('KeyA', azerty)).toBe('Q')
    expect(keyLabel('Digit1', azerty)).toBe('&')
    expect(keyLabel('KeyA')).toBe('A')
    expect(keyLabel('Slash')).toBe('/')
    expect(keyLabel('ShiftLeft')).toBe('Left Shift')
    expect(keyLabel('Numpad4')).toBe('Num 4')
    expect(keyLabel('PageUp')).toBe('Page Up')
    expect(keyLabel('Digit1')).toBe('1')
    expect(keyLabel('ArrowLeft')).toBe('←')
    expect(padLabel('Pad4')).toBe('LB')
  })

  it('say which names are only key positions', () => {
    expect(isKeyPosition('KeyA')).toBe(true)
    expect(isKeyPosition('Slash')).toBe(true)
    expect(isKeyPosition('KeyA', new Map([['KeyA', 'q']]))).toBe(false)
    // The digit row, arrows and named keys read the same on every layout.
    for (const code of ['Digit1', 'ArrowLeft', 'Space', 'ShiftLeft']) expect(isKeyPosition(code)).toBe(false)
  })

  it('are built from the live bindings', () => {
    const layout = new Map([['KeyA', 'a'], ['KeyD', 'd'], ['KeyW', 'w'], ['KeyZ', 'z'], ['Slash', '/'], ['KeyP', 'p'], ['KeyR', 'r'], ['KeyH', 'h']])
    expect(buildControlsHint(DEFAULT_BINDINGS.keys, layout).flip).toBe('1 / 0, ← / →, A / D to Flip')
    const hint = buildControlsHint(resolveBindings({ flipperLeft: ['KeyZ'], flipperRight: [] }).keys, layout)
    expect(hint.flip).toBe('Z / — to Flip')
    expect(hint.bar).toContain('Z/—: Flippers')
    expect(hint.bar).toContain('Space/Enter: Launch')
    expect(hint.bar).toContain('W, Z, /: Nudge')
    expect(hint.bar).toContain('L: Stage Map')
    expect(buildControlsHint(resolveBindings({ flipperLeft: ['KeyL'] }).keys, layout).bar).not.toContain('Stage Map')
  })
})

// -------------------------------------------------------------------- tapes

function keyEvent(code: string): KeyboardEvent {
  return { code, preventDefault() {}, target: null } as unknown as KeyboardEvent
}

/** Play `steps` (key down / up, or one physics tick) and return the tape they record. */
function record(steps: Array<['down' | 'up', string] | ['tick']>) {
  let step = 0
  const handler = new InputHandler({
    onFlipperLeft() {}, onFlipperRight() {}, onPlunger() {}, onNudge() {}, onPause() {}, onReset() {},
    onStart() {}, onAdventureToggle() {},
    getState: () => GameState.PLAYING,
    getTiltActive: () => false,
    getSimStep: () => step,
  }, true)
  const recorder = new ReplayRecorder()
  recorder.start({ version: 4, buildId: 't', mapId: 'neon-helix', seed: 1, physicsEngine: 'wasm-owner', renderer: 'webgl2', createdAt: '2026-12-29T00:00:00.000Z' })
  for (const [kind, code] of steps) {
    if (kind === 'down') handler.handleKeyDown(keyEvent(code!))
    else if (kind === 'up') handler.handleKeyUp(keyEvent(code!))
    else {
      handler.pollHeldFlipperKeys()
      handler.updatePlungerCharge()
      recorder.recordFrame({ ...handler.processBufferedInputs(), timestamp: 0 })
      step += 30
    }
  }
  return recorder.stop(0)!.frames
}

/** A short rally, written against whichever keys are bound. */
function rally(k: { left: string; right: string; plunge: string; nudge: string }) {
  return record([
    ['down', k.plunge], ['tick'], ['tick'], ['up', k.plunge], ['tick'],
    ['down', k.left], ['tick'], ['down', k.right], ['tick'], ['up', k.left], ['tick'],
    ['down', k.nudge], ['up', k.nudge], ['tick'], ['up', k.right], ['tick'],
  ])
}

describe('tapes record actions, not keys', () => {
  const classic = () => rally({ left: 'Digit1', right: 'Digit0', plunge: 'Space', nudge: 'KeyZ' })

  it('records the same frames for every default key', () => {
    const tape = classic()
    expect(tape.some((f) => f.flipperLeft === true)).toBe(true)
    expect(tape.some((f) => f.plungerCharge !== null)).toBe(true)
    expect(rally({ left: 'ArrowLeft', right: 'ArrowRight', plunge: 'Enter', nudge: 'KeyZ' })).toEqual(tape)
    expect(rally({ left: 'KeyA', right: 'KeyD', plunge: 'NumpadEnter', nudge: 'KeyZ' })).toEqual(tape)
  })

  it('records the same frames after rebinding', () => {
    const tape = classic()
    saveBinding('keys', 'flipperLeft', ['KeyF'])
    saveBinding('keys', 'flipperRight', ['KeyJ'])
    saveBinding('keys', 'plunge', ['KeyK'])
    saveBinding('keys', 'nudgeLeft', ['KeyU'])
    expect(rally({ left: 'KeyF', right: 'KeyJ', plunge: 'KeyK', nudge: 'KeyU' })).toEqual(tape)
    // The old keys are gone.
    expect(classic().every((f) => f.flipperLeft === null && f.nudge === null)).toBe(true)
  })

  it('keeps a flipper up while another of its keys is held', () => {
    const tape = record([
      ['down', 'KeyA'], ['tick'], ['down', 'ArrowLeft'], ['tick'], ['up', 'ArrowLeft'], ['tick'], ['up', 'KeyA'], ['tick'], ['tick'],
    ])
    expect(tape.map((f) => f.flipperLeft)).toEqual([true, true, true, false, null])
  })
})

describe('gamepad', () => {
  it('reads the player\'s buttons', () => {
    saveBinding('pad', 'flipperLeft', ['Pad10'])
    const buttons = Array.from({ length: 17 }, () => ({ pressed: false }))
    const pad = { index: 0, id: 'pad', buttons, axes: [0, 0], connected: true }
    vi.stubGlobal('navigator', { getGamepads: () => [pad] })
    const onPause = vi.fn()
    let state = GameState.PLAYING
    let suspended = false
    const handler = new InputHandler({
      onFlipperLeft() {}, onFlipperRight() {}, onPlunger() {}, onNudge() {}, onPause, onReset() {},
      onStart() {}, onAdventureToggle() {},
      getState: () => state,
      getTiltActive: () => false,
      isSuspended: () => suspended,
    }, true)
    handler.setupGamepad()
    window.dispatchEvent(Object.assign(new Event('gamepadconnected'), { gamepad: pad }))
    const poll = () => {
      handler.pollGamepad()
      return handler.processBufferedInputs()
    }

    poll()
    buttons[4]!.pressed = true // LB is no longer the left flipper
    expect(poll().flipperLeft).toBeNull()
    buttons[10]!.pressed = true
    expect(poll().flipperLeft).toBe(true)
    buttons[10]!.pressed = false
    expect(poll().flipperLeft).toBe(false)

    buttons[14]!.pressed = true
    expect(poll().nudge).toEqual({ x: -0.6, y: 0, z: 0.3 })

    // Start pauses; while paused a flipper button no longer resumes (the pause menu has the pad).
    buttons[9]!.pressed = true
    poll()
    expect(onPause).toHaveBeenCalledTimes(1)
    state = GameState.PAUSED
    buttons[9]!.pressed = false
    buttons[5]!.pressed = true
    poll()
    expect(onPause).toHaveBeenCalledTimes(1)

    // A dialog has the pad: nothing held while it was up fires when it closes.
    state = GameState.PLAYING
    suspended = true
    buttons[10]!.pressed = true
    poll()
    suspended = false
    expect(poll().flipperLeft).toBeNull()
  })
})

describe('a pause under held inputs', () => {
  function play() {
    const buttons = Array.from({ length: 17 }, () => ({ pressed: false }))
    const pad = { index: 0, id: 'pad', buttons, axes: [0, 0], connected: true }
    vi.stubGlobal('navigator', { getGamepads: () => [pad] })
    const game = { state: GameState.PLAYING }
    const handler = new InputHandler({
      onFlipperLeft() {}, onFlipperRight() {}, onPlunger() {}, onNudge() {}, onReset() {},
      onPause: () => { game.state = GameState.PAUSED },
      onStart() {}, onAdventureToggle() {},
      getState: () => game.state,
      getTiltActive: () => false,
    }, true)
    handler.setupGamepad()
    window.dispatchEvent(Object.assign(new Event('gamepadconnected'), { gamepad: pad }))
    const poll = () => {
      handler.pollGamepad()
      return handler.processBufferedInputs()
    }
    const set = (index: number, down: boolean) => { buttons[index]!.pressed = down }
    poll()
    return { handler, game, poll, set }
  }

  it('lets go of the pad\'s flipper and plunger, without launching', () => {
    const { handler, game, poll, set } = play()
    set(4, true) // LB: left flipper
    set(2, true) // X: plunger
    expect(poll().flipperLeft).toBe(true)
    expect(handler.isPlungerHeld()).toBe(true)

    set(9, true) // Start
    expect(poll().flipperLeft).toBe(false)
    expect(handler.isPlungerHeld()).toBe(false)

    for (const button of [4, 2, 9]) set(button, false)
    poll()
    game.state = GameState.PLAYING
    expect(poll().plungerCharge).toBeNull()
  })

  it('ignores a button the pause menu used until it is released', () => {
    const { game, poll, set } = play()
    game.state = GameState.PAUSED
    poll()
    // B resumes from the menu before the game reads the pad in that frame.
    set(1, true)
    game.state = GameState.PLAYING
    expect(poll().flipperRight).toBeNull()
    expect(poll().flipperRight).toBeNull()
    set(1, false)
    poll()
    set(1, true)
    expect(poll().flipperRight).toBe(true)
  })

  it('cancels a charge whose key can no longer be released', () => {
    const { handler } = play()
    handler.handleKeyDown(keyEvent('Space'))
    expect(handler.isPlungerHeld()).toBe(true)
    handler.releaseAllKeys()
    expect(handler.isPlungerHeld()).toBe(false)
  })
})
