import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder'
import { Scene } from '@babylonjs/core/scene'
import type { TransformNode } from '@babylonjs/core/Meshes/transformNode'
import { LampBoard } from '../src/game/physics/lamp-board'
import type { RulesEngine } from '../src/rules/rules-engine'
import { vanillaRunRules } from '../src/rules/vanilla'
import type { MachineDescriptor } from '../src/schemas/machine'
import { DEFAULT_ACCESSIBILITY } from '../src/game-elements/accessibility-config'
import { getTransientUnlitMaterial } from '../src/materials/material-transient'
import { bufferOf, fakeThinMesh } from './helpers/fake-thin-mesh'

function setup(ids: string[], placements?: MachineDescriptor['lamps']) {
  const scene = new (Scene as unknown as new () => never)()
  const parent = { getScene: () => scene } as unknown as TransformNode
  const lit = new Set<string>()
  let engine = { isLit: (id: string) => lit.has(id) } as RulesEngine
  const rules = { ...vanillaRunRules(), program: { handlers: [{ on: 'lane' as const, do: ids.map((light) => ({ light })) }] } }
  const source = { getRulesEngine: () => engine, getRunRules: () => rules }
  const active = { value: false }
  const host = {
    playfieldGroup: parent,
    machine: { lamps: placements },
    accessibility: { ...DEFAULT_ACCESSIBILITY },
    adventureMode: { isActive: () => active.value } as NonNullable<ConstructorParameters<typeof LampBoard>[0]['adventureMode']>,
  }
  const fake = fakeThinMesh()
  vi.mocked(MeshBuilder.CreateDisc).mockReturnValue(fake.mesh)
  const board = new LampBoard(host, source)
  return {
    board, fake, lit, rules, parent, scene, active, host,
    newEngine: () => { lit.clear(); engine = { isLit: (id: string) => lit.has(id) } as RulesEngine },
  }
}

beforeEach(() => vi.mocked(MeshBuilder.CreateDisc).mockClear())

describe('rules lamp inserts', () => {
  it('uses sensor coordinates, authored precedence, deck-local transforms and one shared-material mesh', () => {
    const f = setup(['inlane-left', 'inlane-right', 'lock'], {
      'inlane-right': { x: 2, z: 3, radius: 0.7 },
      lock: { x: -1, z: 4, color: '#ff8800' },
    })
    f.board.update(false)
    expect(MeshBuilder.CreateDisc).toHaveBeenCalledTimes(1)
    expect(f.fake.mesh.parent).toBe(f.parent)
    expect(f.fake.raw.material).toBe(getTransientUnlitMaterial(f.scene))
    expect(f.fake.state.count).toBe(3)
    expect(f.fake.raw.alwaysSelectAsActiveMesh).toBe(true)
    expect(f.fake.raw.isPickable).toBe(false)
    expect(f.fake.raw.thinInstanceSetBuffer).toHaveBeenCalledWith('matrix', expect.any(Float32Array), 16, false)
    expect(f.fake.raw.thinInstanceSetBuffer).toHaveBeenCalledWith('color', expect.any(Float32Array), 4, false)
    const m = bufferOf(f.fake, 'matrix')
    expect(Array.from(m.slice(12, 15))).toEqual([-5.5, expect.closeTo(-0.93), -8])
    expect(Array.from(m.slice(28, 31))).toEqual([2, expect.closeTo(-0.93), 3])
    expect(m[16]).toBeCloseTo(0.7)
    // The local normal faces +Y, so the insert is visible from above.
    expect(m[9]).toBeLessThan(0)
    expect(m[6]).toBeGreaterThan(0)
  })

  it('pulls the latest state, writes only colours and keeps off targets dim', () => {
    const f = setup(['lock', 'lock'], { lock: { x: 0, z: 0, color: '#ff8800' } })
    f.lit.add('lock')
    f.board.update(false)
    const colors = bufferOf(f.fake, 'color')
    expect(Array.from(colors)).toEqual([1, expect.closeTo(136 / 255), 0, 1])
    const material = f.fake.raw.material
    f.lit.delete('lock')
    f.board.update(true)
    expect(colors[0]).toBeCloseTo(0.2)
    expect(f.fake.raw.setEnabled).not.toHaveBeenCalled()
    expect(f.fake.raw.material).toBe(material)
    expect(f.fake.raw.thinInstanceBufferUpdated.mock.calls.every((call) => call[0] === 'color')).toBe(true)
    f.fake.raw.thinInstanceBufferUpdated.mockClear()
    f.board.update(false)
    expect(f.fake.raw.thinInstanceBufferUpdated).not.toHaveBeenCalled()
  })

  it('warns once per unplaced id across runs and creates no empty mesh', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const f = setup(['missing', 'missing'])
    f.board.update(true)
    f.newEngine()
    f.board.update(false)
    expect(warn).toHaveBeenCalledExactlyOnceWith('[lamps] No playfield placement for "missing"')
    expect(MeshBuilder.CreateDisc).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  it('resets from engine identity without a cue, and uses the new run’s program', () => {
    const f = setup(['inlane-left'])
    f.lit.add('inlane-left')
    f.board.update(false)
    f.newEngine()
    f.fake.raw.thinInstanceSetBuffer.mockClear()
    f.board.update(false)
    expect(bufferOf(f.fake, 'color')[1]).toBeCloseTo(0.2 * 217 / 255)
    f.rules.program.handlers = []
    f.newEngine()
    f.board.update(false)
    expect(f.fake.raw.dispose).toHaveBeenCalledTimes(2)
  })

  it('hides during adventure, restores current state, and disposes only its mesh', () => {
    const f = setup(['inlane-left'])
    f.board.update(false)
    const material = f.fake.mesh.material!
    const dispose = vi.spyOn(material, 'dispose')
    f.active.value = true
    f.lit.add('inlane-left')
    f.board.update(true)
    expect(f.fake.state.enabled).toBe(false)
    f.active.value = false
    f.board.update(false)
    expect(f.fake.state.enabled).toBe(true)
    expect(bufferOf(f.fake, 'color')[1]).toBeCloseTo(217 / 255)
    f.board.dispose()
    expect(f.fake.raw.dispose).toHaveBeenCalled()
    expect(dispose).not.toHaveBeenCalled()
  })
})
