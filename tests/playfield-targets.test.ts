/**
 * Drop targets and banks (#658, slice 2): the state in `TargetBank`, and the same targets — and
 * magnets (#673; their state is in tests/playfield-magnets.test.ts) — on the game's table (`GameObjects`, Babylon stubbed) and on the headless one. The C++ owner exports a
 * table's statics in world creation order, and a snapshot refuses a table whose statics differ, so
 * the two builders have to author the same bodies in the same order.
 * On the compiled engine: tests/playfield-targets-wasm.test.ts.
 */

import { describe, expect, it, vi } from 'vitest'

interface StubMesh {
  name: string
  position: { x: number; y: number; z: number }
  material: unknown
  isVisible: boolean
}

function stubMesh(name: string): StubMesh {
  const v3 = () => ({ x: 0, y: 0, z: 0, set(x: number, y: number, z: number) { Object.assign(this, { x, y, z }) } })
  let disposed = false
  return Object.assign(
    { name, position: v3(), rotation: v3(), scaling: v3(), material: null, isVisible: true },
    {
      addLODLevel: () => {},
      thinInstanceSetBuffer: () => {},
      isDisposed: () => disposed,
      dispose: () => { disposed = true },
    },
  )
}

// One module behind every `@babylonjs/core/*` path (the Vitest alias), so one stub carries it all.
vi.mock('@babylonjs/core/Meshes/mesh', () => {
  class Color3 {
    static FromHexString = () => new Color3()
    static White = () => new Color3()
    clone = () => new Color3()
    scale = () => new Color3()
  }
  class Vector3 {
    constructor(public x = 0, public y = 0, public z = 0) {}
  }
  class Quaternion {
    constructor(public x = 0, public y = 0, public z = 0, public w = 1) {}
  }
  const create = (name: string) => stubMesh(name)
  return {
    MeshBuilder: { CreateCylinder: create, CreateSphere: create, CreateTorus: create, CreateBox: create },
    Mesh: { MergeMeshes: (meshes: { name: string }[]) => stubMesh(`${meshes[0]!.name}_merged`) },
    AbstractMesh: class {},
    Color3,
    PBRMaterial: class {},
    Quaternion,
    Scene: class {},
    StandardMaterial: class {},
    TransformNode: class {},
    Vector3,
  }
})
vi.mock('../src/materials', () => ({
  // `getXMaterial(color, …)` → a name that tells the materials apart.
  getMaterialLibrary: () => new Proxy({}, { get: (_, key) => (color?: string) => ({ name: `${String(key)}:${color}` }) }),
}))
vi.mock('../src/materials/material-basic', () => ({ createStandardMaterial: (_: unknown, name: string) => ({ name }) }))

import { GameConfig } from '../src/config'
import type { PhysicsBody } from '../src/core/physics-api'
import { GameObjects } from '../src/objects/object-core'
import type { Playfield } from '../src/schemas/playfield'
import { HeadlessTable } from '../src/sim/headless-table'
import { CATCHER_TARGET_ID, TargetBank } from '../src/table/target-bank'
import type { WasmBody } from '../src/wasm/wasm-body'
import { WASM_PHYSICS_API as api } from '../src/wasm/wasm-physics-api'
import { WasmTableWorld } from '../src/wasm/wasm-table-world'
import { asSimEngine, makeFakeWasmEngine } from './helpers/fake-wasm-engine'

const PLAYFIELD: Playfield = {
  omit: ['bumpers'],
  elements: [
    // Targets first: they are authored after the walls whatever the file's order.
    { kind: 'target', from: { x: -3, z: 9 }, to: { x: -1.5, z: 9 }, id: 'a', bank: 'fire', color: '#ff0000' },
    { kind: 'target', from: { x: 1.5, z: 9 }, to: { x: 3, z: 9.5 }, id: 'b', bank: 'fire' },
    { kind: 'bumper', x: 0, z: 12, scale: 1.2 },
    { kind: 'wall', from: { x: -9.9, z: 4 }, to: { x: -6.5, z: 0.5 } },
    { kind: 'target', from: { x: 5, z: 6 }, to: { x: 6.5, z: 6 }, id: 'solo' },
    { kind: 'bumper', x: 4, z: 14 },
  ],
}

/** The same table with two magnets, one of them ahead of everything in the file. */
const MAGNET_PLAYFIELD: Playfield = {
  ...PLAYFIELD,
  elements: [
    { kind: 'magnet', x: -2, z: 6, id: 'left', color: '#ff0000' },
    ...PLAYFIELD.elements,
    { kind: 'magnet', x: 2, z: 6, id: 'right', radius: 1.5, pull: 30, holdTicks: 2 },
  ],
}

const newWorld = () => new WasmTableWorld(asSimEngine(makeFakeWasmEngine()), { x: 0, y: -9.81, z: -5 })

function gameTable(playfield: Playfield | null) {
  const world = newWorld()
  const objects = new GameObjects({} as never, world, api, GameConfig)
  objects.createBumpers()
  objects.createPachinkoField()
  if (playfield) objects.rebuildMutableToys(null, playfield)
  return { world, objects }
}

function headlessTable(playfield: Playfield | null) {
  const world = newWorld()
  const objects = new HeadlessTable(world, api)
  objects.createBumpers()
  objects.createPachinkoField(null)
  if (playfield) objects.rebuildMutableToys(null, playfield)
  return { world, objects }
}

/** What the owner would export: the bodies in scope, in creation order, with everything C++ is told. */
function exported({ world, objects }: { world: WasmTableWorld; objects: { getWasmExportBodies(): Iterable<PhysicsBody> } }) {
  const scope = new Set(objects.getWasmExportBodies())
  return world.allBodies()
    .filter((b: WasmBody) => scope.has(b))
    .map((b) => ({ at: b.translation(), rotation: b.rotation(), colliders: b.colliders.map((c) => c.desc) }))
}

/** A body that only remembers whether its collider is on. */
function stubBody() {
  let enabled = true
  return { setEnabled: (on: boolean) => { enabled = on }, isEnabled: () => enabled } as unknown as PhysicsBody
}

function makeBank() {
  const bank = new TargetBank(() => 0.05)
  const [catcher, a, b, solo] = [stubBody(), stubBody(), stubBody(), stubBody()]
  bank.add(catcher, { id: CATCHER_TARGET_ID })
  bank.add(a, { id: 'a', bank: 'fire', drops: true })
  bank.add(b, { id: 'b', bank: 'fire', drops: true })
  bank.add(solo, { id: 'solo', drops: true })
  return { bank, catcher, a, b, solo }
}

describe('TargetBank', () => {
  it('completes a bank on the hit that downs its last standing target, once', () => {
    const { bank, a, b } = makeBank()
    expect(bank.deactivate(a)).toEqual({ index: 1, id: 'a', bank: 'fire', bankComplete: false })
    expect(bank.deactivate(a)).toBeNull() // a second ball, or a contact dispatched after it fell
    expect(bank.deactivate(b)).toEqual({ index: 2, id: 'b', bank: 'fire', bankComplete: true })
    expect(bank.deactivate(b)).toBeNull()
  })

  it('a target outside a bank completes nothing', () => {
    const { bank, catcher, solo } = makeBank()
    expect(bank.deactivate(catcher)).toMatchObject({ id: 'catcher', bank: undefined, bankComplete: false })
    expect(bank.deactivate(solo)).toMatchObject({ id: 'solo', bank: undefined, bankComplete: false })
  })

  it('a banked target stays down until its bank is reset; an unbanked one comes back on the timer', () => {
    const { bank, a, b, solo } = makeBank()
    bank.deactivate(a)
    bank.deactivate(b)
    bank.deactivate(solo)
    const up: number[] = []
    for (let i = 0; i < 100; i++) bank.update(0.03, (n) => up.push(n))
    expect(up).toEqual([3])
    expect([a, b, solo].map((t) => t.isEnabled())).toEqual([false, false, true])
    bank.resetBank('ice', (n) => up.push(n)) // no such bank
    expect(up).toEqual([3])
    bank.resetBank('fire', (n) => up.push(n))
    expect(up).toEqual([3, 1, 2])
    expect(a.isEnabled() && b.isEnabled()).toBe(true)
    bank.deactivate(a)
    expect(bank.deactivate(b)?.bankComplete).toBe(true) // and it completes again
  })

  it('switches a downed target\'s collider off, never the catcher\'s', () => {
    const { bank, catcher, a } = makeBank()
    bank.deactivate(a)
    bank.deactivate(catcher)
    expect(a.isEnabled()).toBe(false)
    expect(catcher.isEnabled()).toBe(true)
  })

  it('leaving adventure does not stand a downed target up, and a reset during it does not switch one on', () => {
    const { bank, catcher, a, b } = makeBank()
    bank.deactivate(a)
    bank.setTableEnabled(false)
    expect([catcher, a, b].map((t) => t.isEnabled())).toEqual([false, false, false])
    bank.setTableEnabled(true)
    expect([catcher, a, b].map((t) => t.isEnabled())).toEqual([true, false, true])
    bank.setTableEnabled(false)
    bank.resetBank('fire')
    expect(a.isEnabled()).toBe(false)
    bank.setTableEnabled(true)
    expect(a.isEnabled()).toBe(true)
  })

  it('a new run stands everything up', () => {
    const { bank, a, solo } = makeBank()
    bank.deactivate(a)
    bank.deactivate(solo)
    bank.reset()
    expect(bank.active).toEqual([true, true, true, true])
    expect(a.isEnabled() && solo.isEnabled()).toBe(true)
  })
})

describe('a playfield\'s targets on both tables', () => {
  it.each([['a playfield with targets', PLAYFIELD], ['one with magnets', MAGNET_PLAYFIELD], ['the vanilla table', null]])(
    'the game and the headless table export the same statics in the same order: %s',
    (_, playfield) => {
      const game = exported(gameTable(playfield))
      expect(game.length).toBeGreaterThan(5)
      expect(exported(headlessTable(playfield))).toEqual(game)
    },
  )

  it('authors targets after the walls, in the file\'s order, as solid boxes', () => {
    const tail = exported(headlessTable(PLAYFIELD)).slice(-4)
    expect(tail.map((b) => b.at.x)).toEqual([-8.2, -2.25, 2.25, 5.75])
    for (const b of tail) expect(b.colliders.map((c) => c.shape.kind)).toEqual(['box'])
  })

  it.each([['game', gameTable], ['headless', headlessTable]])('hits report id, bank and completion: %s', (_, table) => {
    const { objects } = table(PLAYFIELD)
    const [catcher, a, b, solo] = objects.getTargetBodies()
    expect(objects.deactivateTarget(catcher!)).toMatchObject({ id: 'catcher', bankComplete: false })
    expect(objects.deactivateTarget(a!)).toMatchObject({ id: 'a', bank: 'fire', bankComplete: false })
    expect(objects.deactivateTarget(solo!)).toMatchObject({ id: 'solo', bank: undefined })
    expect(objects.deactivateTarget(b!)).toMatchObject({ id: 'b', bank: 'fire', bankComplete: true })
    expect(a!.isEnabled()).toBe(false)
    objects.resetTargetBank('fire')
    expect(a!.isEnabled() && b!.isEnabled()).toBe(true)
    expect(solo!.isEnabled()).toBe(false)
  })

  it('a rebuild forgets the old table\'s targets', () => {
    for (const { world, objects } of [gameTable(PLAYFIELD), headlessTable(PLAYFIELD)]) {
      const old = objects.getTargetBodies().slice()
      objects.rebuildMutableToys(null, null)
      expect(objects.getTargetBodies()).toHaveLength(1) // the catcher
      for (const body of old) expect(world.getRigidBody(body.handle)).toBeNull()
    }
  })
})

describe('a playfield\'s magnets on both tables', () => {
  const magnetsOf = (objects: GameObjects | HeadlessTable) =>
    (objects.getWasmExportBodies() as WasmBody[]).filter((b) => b.colliders[0]?.desc.shape.kind === 'pointPullField')
  const ballAt = (x: number) => ({ translation: () => ({ x, y: GameConfig.ball.radius, z: 6 }), isDynamic: () => true }) as unknown as PhysicsBody

  it('are authored last, in the file\'s order, and add nothing else', () => {
    const table = exported(headlessTable(MAGNET_PLAYFIELD))
    expect(table.slice(-2).map((b) => b.colliders[0]!.shape)).toMatchObject([
      { kind: 'pointPullField', field: { center: { x: -2, z: 6 }, radius: 2.5, maxPull: 40 } },
      { kind: 'pointPullField', field: { center: { x: 2, z: 6 }, radius: 1.5, maxPull: 30 } },
    ])
    // The pins stand clear of a held ball, so the lattice is the one thing that may differ.
    const solids = (t: typeof table) => t.filter((b) => !['pinField', 'pointPullField'].includes(b.colliders[0]!.shape.kind))
    expect(solids(table)).toEqual(solids(exported(headlessTable(PLAYFIELD))))
  })

  it.each([['game', gameTable], ['headless', headlessTable]])('switch, hold, and stop at a new run: %s', (_, table) => {
    const { objects } = table(MAGNET_PLAYFIELD)
    const [left, right] = magnetsOf(objects)
    expect([left!.isEnabled(), right!.isEnabled()]).toEqual([false, false])
    objects.setMagnet('right', null)
    expect([left!.isEnabled(), right!.isEnabled()]).toEqual([false, true])
    const ball = ballAt(2.1)
    expect(objects.updateMagnets([ball])).toEqual([])
    expect(objects.updateMagnets([ball])).toEqual([{ id: 'right', ball }])
    objects.resetPlayfield()
    expect(right!.isEnabled()).toBe(false)
  })

  it('adventure switches a running magnet off and on again, and leaves one that is off alone', () => {
    const { objects } = gameTable(MAGNET_PLAYFIELD)
    const [left, right] = magnetsOf(objects)
    objects.setMagnet('left', null)
    objects.setTableBodiesEnabled(false)
    expect([left!.isEnabled(), right!.isEnabled()]).toEqual([false, false])
    objects.setTableBodiesEnabled(true)
    expect([left!.isEnabled(), right!.isEnabled()]).toEqual([true, false])
  })

  it('a rebuild forgets the old table\'s magnets', () => {
    for (const { world, objects } of [gameTable(MAGNET_PLAYFIELD), headlessTable(MAGNET_PLAYFIELD)]) {
      const old = magnetsOf(objects)
      objects.rebuildMutableToys(null, null)
      objects.setMagnet('left', null)
      expect(magnetsOf(objects)).toEqual([])
      for (const body of old) expect(world.getRigidBody(body.handle)).toBeNull()
    }
  })

  it('the ring lights while the magnet is on (a material swap, which thaws the frozen scene)', () => {
    const { objects } = gameTable(MAGNET_PLAYFIELD)
    const ring = objects.getPinballMeshes().find((m) => m.name === 'playfieldMagnet') as unknown as StubMesh
    const material = () => (ring.material as { name: string }).name
    expect(material()).toBe('getEnergyMaterial:#1f0000')
    objects.setMagnet('left', 1)
    expect(material()).toBe('getEnergyMaterial:#ff0000')
    objects.updateMagnets([])
    expect(material()).toBe('getEnergyMaterial:#1f0000')
  })
})

describe('target meshes', () => {
  const targetMeshes = (objects: GameObjects) =>
    objects.getPinballMeshes().filter((m) => m.name === 'playfieldTarget') as unknown as StubMesh[]
  const look = (m: StubMesh) => ({ y: m.position.y, material: (m.material as { name: string }).name, visible: m.isVisible })

  it('a downed target sinks and changes material (which thaws the frozen scene), and stands up again', () => {
    const { objects } = gameTable(PLAYFIELD)
    const [a] = targetMeshes(objects)
    const up = look(a!)
    expect(up.material).toBe('getEnergyMaterial:#ff0000')
    const body = objects.getTargetBodies()[1]!
    objects.deactivateTarget(body)
    const down = look(a!)
    expect(down.visible).toBe(true)
    expect(down.y).toBeLessThan(up.y - 1)
    expect(down.material).toBe('getEnergyMaterial:#1f0000')
    objects.resetTargetBank('fire')
    expect(look(a!)).toEqual(up)
    objects.deactivateTarget(body)
    objects.resetPlayfield()
    expect(look(a!)).toEqual(up)
  })

  it('the catcher still only hides', () => {
    const { objects } = gameTable(PLAYFIELD)
    const catcher = objects.getPinballMeshes().find((m) => m.name === 'catcher') as unknown as StubMesh
    const y = catcher.position.y
    objects.deactivateTarget(objects.getTargetBodies()[0]!)
    expect(catcher).toMatchObject({ isVisible: false, position: { y } })
    objects.updateTargets(GameConfig.gameplay.targetRespawnTime)
    expect(catcher.isVisible).toBe(true)
  })
})
