import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TransformNode } from '@babylonjs/core/Meshes/transformNode'
import { fakeThinMesh, bufferOf } from './helpers/fake-thin-mesh'
import { makePhysicsHostShell } from './helpers/make-physics-host'
import { vanillaRunRules } from '../src/rules/vanilla'

let release: () => void
let loaded = vi.fn<() => void>()

beforeEach(() => {
  vi.resetModules()
  loaded = vi.fn()
  const pending = new Promise<void>((resolve) => { release = resolve })
  vi.doMock('../src/game/physics/lamp-board', async () => {
    loaded()
    await pending
    return vi.importActual('../src/game/physics/lamp-board')
  })
})

afterEach(() => {
  release()
  vi.doUnmock('../src/game/physics/lamp-board')
  vi.restoreAllMocks()
})

async function setup(lamps = true) {
  const { GamePhysicsController } = await import('../src/game/physics/physics-controller')
  const { MeshBuilder } = await import('@babylonjs/core/Meshes/meshBuilder')
  const { Scene } = await import('@babylonjs/core/scene')
  const scene = new (Scene as unknown as new () => never)()
  const fake = fakeThinMesh()
  vi.mocked(MeshBuilder.CreateDisc).mockReturnValue(fake.mesh)
  const host = makePhysicsHostShell({ physics: {}, ballManager: null, gameObjects: null })
  Object.assign(host, { playfieldGroup: { getScene: () => scene } as unknown as TransformNode })
  const controller = new GamePhysicsController(host)
  const rules = {
    ...vanillaRunRules(),
    program: { handlers: lamps ? [
      { on: 'lane' as const, do: [{ light: 'inlane-left' }] },
      { on: 'target' as const, do: [{ unlight: 'inlane-left' }] },
    ] : [] },
  }
  controller.scoringBridge.setRules(rules, 'fixture')
  controller.updateVisuals()
  const finish = async () => {
    release()
    await vi.dynamicImportSettled()
  }
  return { controller, host, fake, rules, finish }
}

describe('lazy rules lamp board', () => {
  it('never requests the board for a run without light actions, even on a lamp cue', async () => {
    const f = await setup(false)
    f.host.eventBus.emit('rules:cue', { lamp: 'inlane-left', on: true })
    f.controller.updateVisuals()
    await f.finish()
    expect(loaded).not.toHaveBeenCalled()
    expect(f.fake.raw.thinInstanceSetBuffer).not.toHaveBeenCalled()
    f.controller.dispose()
  })

  it.each([false, true])('pulls cues before the import resolves (unlight afterwards: %s)', async (unlight) => {
    const f = await setup()
    f.controller.scoringBridge.dispatchRules('lane')
    if (unlight) f.controller.scoringBridge.dispatchRules('target')
    f.controller.updateVisuals()
    await f.finish()
    expect(loaded).toHaveBeenCalledTimes(1)
    expect(bufferOf(f.fake, 'color')[1]).toBeCloseTo((unlight ? 0.2 : 1) * 217 / 255)
    f.controller.dispose()
  })

  it.each([false, true])('builds from the current run after a pending-import restart (lamp-free: %s)', async (noLamps) => {
    const f = await setup()
    f.controller.scoringBridge.dispatchRules('lane')
    f.controller.scoringBridge.setRules(noLamps ? vanillaRunRules() : f.rules, 'restarted')
    f.controller.updateVisuals()
    await f.finish()
    if (noLamps) expect(f.fake.raw.thinInstanceSetBuffer).not.toHaveBeenCalled()
    else expect(bufferOf(f.fake, 'color')[1]).toBeCloseTo(0.2 * 217 / 255)
    f.controller.dispose()
  })

  it('does not build after disposal during the import', async () => {
    const f = await setup()
    f.controller.dispose()
    await f.finish()
    expect(f.fake.raw.thinInstanceSetBuffer).not.toHaveBeenCalled()
    f.controller.updateVisuals()
    expect(f.fake.raw.thinInstanceSetBuffer).not.toHaveBeenCalled()
  })

  it('pulls toggles after mounting, and resets on a new engine without game:start', async () => {
    const f = await setup()
    await f.finish()
    f.controller.scoringBridge.dispatchRules('lane')
    f.controller.updateVisuals()
    expect(bufferOf(f.fake, 'color')[1]).toBeCloseTo(217 / 255)
    f.fake.raw.thinInstanceSetBuffer.mockClear()
    f.controller.scoringBridge.setRules(f.rules, 'new-run')
    f.controller.updateVisuals()
    expect(bufferOf(f.fake, 'color')[1]).toBeCloseTo(0.2 * 217 / 255)
    expect(loaded).toHaveBeenCalledTimes(1)
    f.controller.dispose()
    expect(f.fake.raw.dispose).toHaveBeenCalledTimes(2)
  })
})
