/**
 * Playfield magnets (#673): the state in `MagnetBank` — pulses and holds, in sim ticks — and how a
 * step raises `magnetCapture`. That the game's table and the headless one author the same magnets is
 * in tests/playfield-targets.test.ts; the pull itself, on the compiled engine, in
 * tests/playfield-magnets-wasm.test.ts.
 */

import { describe, expect, it, vi } from 'vitest'
import type { PhysicsBody } from '../src/core/physics-api'
import { MAGNET_HOLD_RADIUS, MagnetBank } from '../src/table/magnet-bank'
import { authorPlayfieldMagnet } from '../src/table/playfield'
import { WasmTableWorld } from '../src/wasm/wasm-table-world'
import { addForceField } from '../src/wasm/physics-module-adventure'
import type { WasmPhysicsWorldInstance } from '../src/wasm/wasm-types'
import { asSimEngine, makeFakeWasmEngine } from './helpers/fake-wasm-engine'

const HOLD = 3

function field() {
  let enabled = true
  return { setEnabled: (on: boolean) => { enabled = on }, isEnabled: () => enabled } as unknown as PhysicsBody
}

/** A ball `d` away from the magnet at the origin, until told otherwise. */
function ballAt(d: number) {
  const ball = { d, dynamic: true, translation: () => ({ x: ball.d, y: 0, z: 0 }), isDynamic: () => ball.dynamic }
  return ball as typeof ball & PhysicsBody
}

function makeBank() {
  const shown: Array<[number, boolean]> = []
  const bank = new MagnetBank((i, on) => shown.push([i, on]))
  const [a, b] = [field(), field()]
  bank.add(a, { id: 'a', center: { x: 0, y: 0, z: 0 }, holdTicks: HOLD })
  bank.add(b, { id: 'b', center: { x: 50, y: 0, z: 0 }, holdTicks: 1 })
  /** The ids of the holds completed over `n` steps, one entry per step. */
  const steps = (n: number, ...balls: PhysicsBody[]) => Array.from({ length: n }, () => bank.update(balls).map((c) => c.id).join())
  return { bank, a, b, shown, steps }
}

describe('MagnetBank: on, off and pulse', () => {
  it('starts off, and is on until switched off', () => {
    const { bank, a, b, shown, steps } = makeBank()
    expect([a.isEnabled(), b.isEnabled(), bank.isOn('a')]).toEqual([false, false, false])
    bank.set('a', null)
    steps(1000)
    expect([a.isEnabled(), b.isEnabled(), bank.isOn('a')]).toEqual([true, false, true])
    bank.set('a', 0)
    expect([a.isEnabled(), bank.isOn('a')]).toEqual([false, false])
    expect(shown).toEqual([[0, true], [0, false]])
  })

  it('a pulse lasts its ticks, and the last word wins', () => {
    const { bank, a, shown, steps } = makeBank()
    bank.set('a', 4)
    steps(3)
    expect(a.isEnabled()).toBe(true)
    steps(1)
    expect(a.isEnabled()).toBe(false)
    expect(shown).toEqual([[0, true], [0, false]])

    bank.set('a', 4)
    steps(3)
    bank.set('a', 4) // again: the clock restarts
    steps(3)
    expect(a.isEnabled()).toBe(true)
    bank.set('a', null)
    steps(10)
    expect(a.isEnabled()).toBe(true)
    bank.set('a', 2)
    steps(2)
    expect(a.isEnabled()).toBe(false)
  })

  it('an unknown magnet does nothing', () => {
    const { bank, shown } = makeBank()
    bank.set('c', null)
    expect(bank.isOn('c')).toBe(false)
    expect(shown).toEqual([])
  })

  it('a run starts with everything off and no hold under way', () => {
    const { bank, a, steps } = makeBank()
    const ball = ballAt(0)
    bank.set('a', null)
    steps(HOLD - 1, ball)
    bank.reset()
    expect(a.isEnabled()).toBe(false)
    bank.set('a', null)
    expect(steps(HOLD, ball)).toEqual(['', '', 'a'])
  })
})

describe('MagnetBank: holds', () => {
  it('reports a ball once, on the step it has been held for holdTicks', () => {
    const { bank, steps } = makeBank()
    bank.set('a', null)
    expect(steps(HOLD + 4, ballAt(MAGNET_HOLD_RADIUS))).toEqual(['', '', 'a', '', '', '', ''])
  })

  it('a ball that leaves starts over', () => {
    const { bank, steps } = makeBank()
    const ball = ballAt(0.1)
    bank.set('a', null)
    steps(HOLD - 1, ball)
    ball.d = MAGNET_HOLD_RADIUS + 0.01
    expect(steps(1, ball)).toEqual([''])
    ball.d = 0.1
    expect(steps(HOLD, ball)).toEqual(['', '', 'a'])
  })

  it('counts nothing while off, and a magnet switched off forgets its hold', () => {
    const { bank, steps } = makeBank()
    const ball = ballAt(0)
    expect(steps(10, ball).join('')).toBe('')
    bank.set('a', null)
    steps(HOLD, ball)
    bank.set('a', 0)
    bank.set('a', null)
    expect(steps(HOLD, ball)).toEqual(['', '', 'a'])
  })

  it('a hold that completes on a pulse\'s last tick counts', () => {
    const { bank, a, steps } = makeBank()
    bank.set('a', HOLD)
    expect(steps(HOLD + 1, ballAt(0))).toEqual(['', '', 'a', ''])
    expect(a.isEnabled()).toBe(false)
  })

  it('counts every ball on its own', () => {
    const { bank } = makeBank()
    const [first, second] = [ballAt(0.3), ballAt(-0.3)]
    bank.set('a', null)
    bank.update([first])
    bank.update([first, second])
    expect(bank.update([first, second]).map((c) => c.ball)).toEqual([first])
    expect(bank.update([first, second]).map((c) => c.ball)).toEqual([second])
  })

  it('ignores a ball a toy has captured', () => {
    const { bank, steps } = makeBank()
    const ball = ballAt(0)
    ball.dynamic = false
    bank.set('a', null)
    expect(steps(HOLD * 2, ball).join('')).toBe('')
  })

  it('adventure switches the pull and the holds off, not the clock', () => {
    const { bank, a, steps } = makeBank()
    const ball = ballAt(0)
    bank.set('a', 10)
    steps(1, ball)
    bank.setTableEnabled(false)
    expect(a.isEnabled()).toBe(false)
    expect(steps(4, ball).join('')).toBe('')
    bank.setTableEnabled(true)
    expect(a.isEnabled()).toBe(true)
    expect(steps(HOLD, ball)).toEqual(['', '', 'a'])
    steps(2)
    expect(a.isEnabled()).toBe(false)
    bank.setTableEnabled(false)
    bank.setTableEnabled(true)
    expect(a.isEnabled()).toBe(false)
  })
})

describe('a magnet\'s force field', () => {
  const element = { kind: 'magnet', x: 1, z: 5, id: 'a', radius: 3, pull: 20 } as const

  it('is one body at a resting ball\'s height, clamped at `pull`', () => {
    const world = new WasmTableWorld(asSimEngine(makeFakeWasmEngine()), { x: 0, y: -9.81, z: -5 })
    const body = authorPlayfieldMagnet(world, element)!
    expect(world.allBodies()).toEqual([body])
    expect(world.allBodies()[0]!.colliders.map((c) => c.desc.shape)).toEqual([
      { kind: 'pointPullField', field: { center: { x: 1, y: 0.25, z: 5 }, radius: 3, strength: 60, maxPull: 20, damping: 10 } },
    ])
  })

  it('an engine without force fields gets no magnet', () => {
    expect(authorPlayfieldMagnet({} as never, element)).toBeNull()
  })

  it('reaches the bundle through its own function, and stays dormant on one that predates it', () => {
    const desc = { center: { x: 1, y: 2, z: 3 }, halfExtents: { x: 4, y: 4, z: 4 }, mode: 'point' as const, strength: 5, maxPull: 6, damping: 7, acceleration: true }
    const addPointPullField = vi.fn(() => -7000)
    const world = { addPointPullField, addForceField: vi.fn() } as unknown as WasmPhysicsWorldInstance
    expect(addForceField(world, desc)).toBe(-7000)
    expect(addPointPullField).toHaveBeenCalledWith(1, 2, 3, 4, 5, 6, 7, true)
    expect(addForceField({ addForceField: vi.fn() } as unknown as WasmPhysicsWorldInstance, desc)).toBe(-1)
  })
})
