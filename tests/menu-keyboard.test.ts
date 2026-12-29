/**
 * @vitest-environment happy-dom
 *
 * Enter and Space on the start screen: they start a game, except on a focused control that has its
 * own action — otherwise no menu button could be used from the keyboard (#658).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { InputHandler } from '../src/game-elements/input'
import { GameState } from '../src/game-elements/types'

afterEach(() => { document.body.innerHTML = '' })

describe('Enter / Space on the menu', () => {
  const pressOn = (id: string | null, code: string) => {
    document.body.innerHTML = '<button id="start-btn"></button><button id="machines-btn"><span id="inner"></span></button><select id="cascade-mode"></select>'
    const onStart = vi.fn()
    const noop = () => {}
    const handler = new InputHandler({
      onFlipperLeft: noop, onFlipperRight: noop, onPlunger: noop, onNudge: noop, onPause: noop, onReset: noop,
      onAdventureToggle: noop, onStart, getState: () => GameState.MENU, getTiltActive: () => false,
    }, true)
    const event = new KeyboardEvent('keydown', { code, bubbles: true, cancelable: true })
    const target = id ? document.getElementById(id)! : document.body
    target.addEventListener('keydown', handler.handleKeyDown)
    target.dispatchEvent(event)
    return { started: onStart.mock.calls.length, prevented: event.defaultPrevented }
  }

  it.each(['Enter', 'Space'])('%s starts a game from the page or the Start button', (code) => {
    expect(pressOn(null, code)).toEqual({ started: 1, prevented: true })
    expect(pressOn('start-btn', code)).toEqual({ started: 1, prevented: true })
  })

  it.each(['Enter', 'Space'])('%s on another control is left to that control', (code) => {
    for (const id of ['machines-btn', 'inner', 'cascade-mode']) {
      expect(pressOn(id, code), id).toEqual({ started: 0, prevented: false })
    }
  })
})
