/**
 * Keys no replay records: `J`, `G`, `[`, `]` are developer keys (nothing in a production build),
 * `R`, `H` and the stage map stay player features; on a live run all of them unrank it.
 */
import { describe, expect, it, vi } from 'vitest'
import { DEV_KEY_NOTICE, MID_RUN_SWITCH_NOTICE, RESET_BALL_NOTICE, runBallReset, runDevCheat, runMidRunSwitch } from '../src/game/run-assists'
import { SIM_FAULT_NOTICE, SimFaultPolicy, type SimFaultHost } from '../src/game/sim-fault-policy'

function host({ debug = false, playing = true } = {}) {
  return {
    isDebugHUDAvailable: () => debug,
    stateManager: { isPlaying: () => playing },
    disqualifyRun: vi.fn(),
  }
}

describe('runDevCheat', () => {
  it('does nothing in a production build', () => {
    const h = host({ debug: false })
    const cheat = vi.fn()
    runDevCheat(h, cheat)
    expect(cheat).not.toHaveBeenCalled()
    expect(h.disqualifyRun).not.toHaveBeenCalled()
  })

  it('runs in DEV / ?debug=1 and unranks the run first', () => {
    const h = host({ debug: true })
    const cheat = vi.fn(() => expect(h.disqualifyRun).toHaveBeenCalledWith(DEV_KEY_NOTICE))
    runDevCheat(h, cheat)
    expect(cheat).toHaveBeenCalledTimes(1)
  })

  it('does nothing outside a run', () => {
    const h = host({ debug: true, playing: false })
    const cheat = vi.fn()
    runDevCheat(h, cheat)
    expect(cheat).not.toHaveBeenCalled()
    expect(h.disqualifyRun).not.toHaveBeenCalled()
  })
})

describe('runMidRunSwitch', () => {
  it('switches and unranks a live run, with or without debug', () => {
    const h = host()
    const change = vi.fn()
    runMidRunSwitch(h, change)
    expect(change).toHaveBeenCalledTimes(1)
    expect(h.disqualifyRun).toHaveBeenCalledWith(MID_RUN_SWITCH_NOTICE)
  })

  it('switches without unranking outside a run', () => {
    const h = host({ playing: false })
    const change = vi.fn()
    runMidRunSwitch(h, change)
    expect(change).toHaveBeenCalledTimes(1)
    expect(h.disqualifyRun).not.toHaveBeenCalled()
  })
})

describe('runBallReset', () => {
  it('unranks a live run before the ball moves, with or without debug', () => {
    const h = host()
    const reset = vi.fn(() => expect(h.disqualifyRun).toHaveBeenCalledWith(RESET_BALL_NOTICE))
    runBallReset(h, reset)
    expect(reset).toHaveBeenCalledTimes(1)
  })

  it('resets without unranking outside a run', () => {
    const h = host({ playing: false })
    const reset = vi.fn()
    runBallReset(h, reset)
    expect(reset).toHaveBeenCalledTimes(1)
    expect(h.disqualifyRun).not.toHaveBeenCalled()
  })
})

describe('a disqualified run', () => {
  const policy = () => new SimFaultPolicy({
    replayRunner: { isPlaying: () => false, isStrict: () => false, reject: vi.fn() },
    isRunLive: () => true,
    frame: () => 0,
    onUnranked: vi.fn(),
    endRun: vi.fn(),
    defer: vi.fn(),
  } as SimFaultHost)

  it('stays unranked with its first reason until the next run', () => {
    const p = policy()
    expect(p.disqualify(DEV_KEY_NOTICE)).toBe(true)
    expect(p.disqualify(MID_RUN_SWITCH_NOTICE)).toBe(false)
    p.report({ phase: 'sim', name: 'table', message: 'boom' })
    expect(p.isUnranked()).toBe(true)
    expect(p.getNotice()).toBe(DEV_KEY_NOTICE)
    p.reset()
    expect(p.isUnranked()).toBe(false)
    expect(p.getNotice()).toBeNull()
  })

  it('gives a fault its own reason', () => {
    const p = policy()
    p.report({ phase: 'sim', name: 'table', message: 'boom' })
    expect(p.getNotice()).toBe(SIM_FAULT_NOTICE)
  })
})
