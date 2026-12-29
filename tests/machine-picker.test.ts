/**
 * @vitest-environment happy-dom
 *
 * The machine picker (#658): what the list shows, the three ways to drive it, and the links and
 * best-score keys that decide which machine a page is.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FrameSystem } from '../src/core/frame-scheduler'
import { machineBestKey, machineHref, withPageMachine } from '../src/machine/machine-link'
import { MachineMenu } from '../src/machine/machine-menu'
import { MachinePicker, type MachinePickerHost } from '../src/machine/machine-picker'

const index = readFileSync(join(import.meta.dirname, '../public/machines/index.json'), 'utf8')
const ids = (JSON.parse(index) as { machines: Array<{ id: string }> }).machines.map((m) => m.id)

const loc = (search = '', hash = '') => ({ pathname: '/', search, hash })
const cards = () => [...document.querySelectorAll<HTMLButtonElement>('.machine-card')]
const focused = () => (document.activeElement as HTMLElement | null)?.dataset.machineId
const press = (code: string) => {
  const event = new KeyboardEvent('keydown', { code, bubbles: true, cancelable: true })
  ;(document.activeElement ?? document.body).dispatchEvent(event)
  return event
}

/** Every host made by a test: an open picker traps the document's keys until its Game goes. */
const hosts: AbortController[] = []
let pads: Array<{ connected: boolean; buttons: Array<{ pressed: boolean }>; axes: number[] } | null> = []

function setup(over: Partial<MachinePickerHost> = {}) {
  const abort = new AbortController()
  hosts.push(abort)
  const systems: FrameSystem[] = []
  const open = vi.fn()
  const picker = new MachinePicker({
    signal: abort.signal,
    frames: {
      register: (system, { signal }) => {
        systems.push(system)
        signal.addEventListener('abort', () => systems.splice(systems.indexOf(system), 1))
      },
    },
    currentId: 'classic',
    getBest: (id) => (id === 'weeks-on-fire' ? 12_345 : 0),
    open,
    ...over,
  })
  const frame = () => systems.forEach((s) => s.update(1 / 60))
  return { picker, abort, open, systems, frame }
}

beforeEach(() => {
  document.body.innerHTML = '<button id="machines-btn"></button><p id="machine-label"></p><div id="game-cabinet"></div>'
  vi.stubGlobal('fetch', vi.fn(async () => new Response(index)))
  pads = []
  Object.defineProperty(navigator, 'getGamepads', { configurable: true, value: () => pads })
})
afterEach(() => {
  hosts.splice(0).forEach((h) => h.abort())
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('MachinePicker', () => {
  it('lists every shipped machine with its cabinet, poster and best score, on the current one', async () => {
    const { picker } = setup()
    await picker.show()
    expect(cards().map((c) => c.dataset.machineId)).toEqual(ids)
    const fire = cards()[ids.indexOf('weeks-on-fire')]!
    expect(fire.textContent).toContain('Weeks on Fire')
    expect(fire.textContent).toContain('Classic cabinet')
    expect(fire.textContent).toContain(`Best ${(12_345).toLocaleString()}`)
    expect(fire.querySelector('img')?.getAttribute('src')).toMatch(/backbox\/attract\.png$/)
    expect(cards()[0]!.textContent).toContain('Not played yet')
    expect(cards().filter((c) => c.getAttribute('aria-current') === 'true').map((c) => c.dataset.machineId)).toEqual(['classic'])
    expect(focused()).toBe('classic')
  })

  it('opens a clicked machine and closes; the machine in play only closes', async () => {
    const { picker, open } = setup()
    await picker.show()
    cards()[ids.indexOf('neo')]!.querySelector('img')!.click()
    expect(open).toHaveBeenCalledExactlyOnceWith('neo')
    expect(picker.isShowing()).toBe(false)

    await picker.show()
    cards()[0]!.click()
    expect(open).toHaveBeenCalledTimes(1)
    expect(picker.isShowing()).toBe(false)
  })

  it('moves with the arrows, stays on the list, and keeps its keys from the menu', async () => {
    const menuKeys = vi.fn()
    window.addEventListener('keydown', menuKeys)
    const { picker } = setup()
    await picker.show()
    press('ArrowRight')
    expect(focused()).toBe(ids[1])
    press('End')
    expect(focused()).toBe(ids[ids.length - 1])
    press('ArrowRight')
    expect(focused()).toBe(ids[ids.length - 1])
    press('Home')
    expect(focused()).toBe(ids[0])
    // Enter keeps its default action, a click on the focused card.
    expect(press('Enter').defaultPrevented).toBe(false)
    expect(menuKeys).not.toHaveBeenCalled()

    document.getElementById('machines-btn')!.focus()
    picker.hide()
    press('Enter')
    expect(menuKeys).toHaveBeenCalledTimes(1)
    window.removeEventListener('keydown', menuKeys)
  })

  it('Escape closes it and gives the focus back', async () => {
    const button = document.getElementById('machines-btn')!
    button.focus()
    const { picker, systems } = setup()
    await picker.show()
    expect(systems).toHaveLength(1)
    press('Escape')
    expect(picker.isShowing()).toBe(false)
    expect(document.activeElement).toBe(button)
    expect(systems).toHaveLength(0)
  })

  it('is driven by a gamepad, one step per press, and ignores a button held since before it opened', async () => {
    const buttons = Array.from({ length: 16 }, () => ({ pressed: false }))
    const pad = { connected: true, buttons, axes: [0, 0] }
    pads = [null, pad]
    const { picker, open, frame } = setup()
    buttons[0]!.pressed = true
    await picker.show()
    frame()
    frame()
    expect(open).not.toHaveBeenCalled()
    buttons[0]!.pressed = false
    frame()

    buttons[15]!.pressed = true
    frame()
    frame()
    expect(focused()).toBe(ids[1])
    buttons[15]!.pressed = false
    frame()
    pad.axes[0] = 0.9
    frame()
    expect(focused()).toBe(ids[2])
    pad.axes[0] = 0
    frame()
    buttons[0]!.pressed = true
    frame()
    expect(open).toHaveBeenCalledExactlyOnceWith(ids[2])
  })

  it('says so when the list cannot be loaded, and can still be closed', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"version":1,"machines":[{"id":"x"}]}')))
    const { picker } = setup()
    await picker.show()
    expect(document.querySelector('.machine-picker-status')?.textContent).toBe('The machine list could not be loaded.')
    document.querySelector<HTMLButtonElement>('.machine-picker-close')!.click()
    expect(picker.isShowing()).toBe(false)
  })

  it('goes with its Game, and builds nothing for a disposed one', async () => {
    const { picker, abort } = setup()
    const shown = picker.show()
    abort.abort()
    await shown
    expect(document.getElementById('machine-picker')).toBeNull()
    await picker.show()
    expect(picker.isShowing()).toBe(false)
  })
})

describe('machine links and best-score keys', () => {
  it('keep the classic best under the key it always had, and a shipped machine\'s under its id', () => {
    expect(machineBestKey(null, loc())).toBe('vanilla')
    expect(machineBestKey({ id: 'classic' }, loc('?machine=classic'))).toBe('vanilla')
    expect(machineBestKey({ id: 'weeks-on-fire' }, loc('?machine=weeks-on-fire'))).toBe('weeks-on-fire')
  })

  it('never let a share link or a file write a shipped machine\'s best', () => {
    expect(machineBestKey({ id: 'weeks-on-fire' }, loc('', '#machine=v1.abc'))).toBe('link:weeks-on-fire')
    expect(machineBestKey({ id: 'weeks-on-fire' }, loc('?machine=weeks-on-fire', '#machine=v1.abc'))).toBe('link:weeks-on-fire')
    expect(machineBestKey({ id: 'classic' }, loc('?machine=/my/table.json'))).toBe('link:classic')
  })

  it('open a machine without the run the page was opened for', () => {
    expect(machineHref('neo', loc('?renderer=webgl2&challenge=1:2&map=x&seed=3&cascade=4&live=a&replay=b'))).toBe('/?renderer=webgl2&machine=neo')
    expect(machineHref('classic', loc('?machine=neo&debug=1', '#machine=v1.abc'))).toBe('/?debug=1')
    expect(machineHref('classic', loc())).toBe('/')
  })

  it('a challenge names the machine it was set on', () => {
    const url = 'https://x.test/?challenge=1:2&map=m'
    expect(withPageMachine(url, loc())).toBe(url)
    expect(withPageMachine(url, loc('?machine=weeks-on-fire'))).toBe(`${url}&machine=weeks-on-fire`)
    expect(withPageMachine(url, loc('', '#machine=v1.abc'))).toBe(`${url}#machine=v1.abc`)
  })
})

describe('MachineMenu', () => {
  it('names the machine on the start screen and opens the picker from its button', async () => {
    const abort = new AbortController()
    const menu = new MachineMenu({
      signal: abort.signal,
      frames: { register: () => {} },
      machine: { id: 'neo', name: 'Neo Pinball' },
      location: { ...loc('?machine=neo') } as Location,
      onError: () => {},
    })
    menu.bind()
    expect(document.getElementById('machine-label')?.textContent).toBe('Machine: Neo Pinball')
    expect(menu.isOpen()).toBe(false)
    document.getElementById('machines-btn')!.click()
    await vi.waitFor(() => expect(focused()).toBe('neo'))
    expect(menu.isOpen()).toBe(true)
    abort.abort()
    expect(menu.isOpen()).toBe(false)
  })
})
