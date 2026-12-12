/**
 * #522 — toys that move the ball, or a body the ball touches, run on the sim clock.
 *
 * The same number of fixed steps, driven by 30 Hz and 144 Hz render frames, must hand the
 * engine the same kinematic targets and the same per-step toy clock, tick for tick. The hash
 * folds in every command a toy sends to a body (what `getStateHash()` would see once the C++
 * engine integrates them), so a toy that reads render time or a render-written pose diverges.
 *
 * The moving gate is the real `MovingGateBuilder.updateGate`, and its root is bound to the
 * mesh interpolator exactly as in the game: the interpolator writes an alpha-blended pose into
 * that root every render frame. Before #522 the gate read its kinematic target back from the
 * root, so the target depended on the render rate.
 */
import { describe, expect, it, vi } from 'vitest'
import { Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector'
import { GamePhysicsController } from '../src/game/physics/physics-controller'
import { MovingGateBuilder, movingGatePose, type MovingGateState } from '../src/objects/object-moving-gates'
import type { PhysicsBody } from '../src/core/physics-api'
import { makeBallManagerStub, makeGameObjectsStub, makePhysicsHostShell } from './helpers/make-physics-host'

type V3 = { x: number; y: number; z: number }
type Q = V3 & { w: number }

/** A kinematic body: `setNextKinematic*` sets the target, the engine step commits it. */
function kinematicBody(log: string[], name: string, pos: V3, rot: Q) {
  let cur = { pos: { ...pos }, rot: { ...rot } }
  const next = { pos: { ...pos }, rot: { ...rot } }
  const body = {
    handle: name,
    translation: () => cur.pos,
    rotation: () => cur.rot,
    nextTranslation: () => next.pos,
    nextRotation: () => next.rot,
    setNextKinematicTranslation: (p: V3) => { next.pos = { x: p.x, y: p.y, z: p.z }; log.push(`${name}.t ${p.x} ${p.y} ${p.z}`) },
    setNextKinematicRotation: (q: Q) => { next.rot = { x: q.x, y: q.y, z: q.z, w: q.w }; log.push(`${name}.r ${q.x} ${q.y} ${q.z} ${q.w}`) },
    isFixed: () => false,
    isSleeping: () => false,
    isValid: () => true,
    commit: () => { cur = { pos: { ...next.pos }, rot: { ...next.rot } } },
  }
  return body
}

/** FNV-1a over the command log: the stand-in for the engine's state hash. */
function hash(lines: readonly string[]): string {
  let h = 0x811c9dc5
  for (const line of lines) {
    for (let i = 0; i < line.length; i++) h = Math.imul(h ^ line.charCodeAt(i), 0x01000193) >>> 0
    h = Math.imul(h ^ 10, 0x01000193) >>> 0
  }
  return h.toString(16)
}

function gateState(body: PhysicsBody, animationType: MovingGateState['animationType'], root: unknown = null): MovingGateState {
  return {
    // The panel mesh hangs under the gate root, as `createMovingGate` builds it.
    mesh: { material: null, parent: root } as unknown as MovingGateState['mesh'],
    collideMesh: null as unknown as MovingGateState['collideMesh'],
    body,
    isOpen: false,
    openTimer: 0,
    openDuration: 3.0,
    animationType,
    animationProgress: 0,
    basePosition: new Vector3(1, 0.5, -2),
    baseRotation: new Vector3(0, 0.3, 0),
    slideAxis: 'y',
    slideDistance: 1.5,
    gateColor: '#00ffff',
    hitTime: 0,
  }
}

/** A gate's root as the interpolator writes it (no parent, quaternion rotation). */
function gateRoot() {
  return { position: new Vector3(), rotation: new Vector3(), rotationQuaternion: null as Quaternion | null, parent: null, isDisposed: () => false }
}

/** Run `ticks` fixed steps at `hz` render frames per second; returns the per-tick command hashes. */
function run(hz: number, ticks: number): string[] {
  const log: string[] = []
  const perTick: string[] = []
  // The real `updateGate` / `openGate`, without the constructor's scene and material library.
  const builder = Object.create(MovingGateBuilder.prototype) as MovingGateBuilder
  Object.assign(builder, { eventBus: null, effectIntensity: 1 })
  const startRot = { x: 0, y: Math.sin(0.15), z: 0, w: Math.cos(0.15) }
  const rotateBody = kinematicBody(log, 'gateR', { x: 1, y: 0.5, z: -2 }, startRot)
  const slideBody = kinematicBody(log, 'gateS', { x: 1, y: 0.5, z: -2 }, startRot)
  const roots = [gateRoot(), gateRoot()]
  const gates = [
    gateState(rotateBody as unknown as PhysicsBody, 'rotate', roots[0]),
    gateState(slideBody as unknown as PhysicsBody, 'slide', roots[1]),
  ]
  const bindings = [
    { mesh: roots[0], rigidBody: rotateBody },
    { mesh: roots[1], rigidBody: slideBody },
  ]

  let steps = 0
  const physics = {
    step: vi.fn(() => {
      steps++
      rotateBody.commit()
      slideBody.commit()
      return 0
    }),
    getStepCount: () => steps,
    getWorld: () => null,
    isWasmActive: () => false,
    isWasmOwnerMode: () => false,
  }
  const toy = (name: string) => ({ update: (dt: number) => { log.push(`${name} ${dt}`) } })
  const host = makePhysicsHostShell({
    physics,
    ballManager: makeBallManagerStub(),
    gameObjects: makeGameObjectsStub({ getBindings: vi.fn(() => bindings) }),
  })
  ;(host.engine.getDeltaTime as ReturnType<typeof vi.fn>).mockReturnValue(1000 / hz)
  Object.assign(host, {
    movingGateBuilder: builder,
    gateStates: gates,
    magSpinFeeder: toy('magSpin'),
    nanoLoomFeeder: toy('nanoLoom'),
    prismCoreFeeder: toy('prismCore'),
    gaussCannon: toy('gauss'),
    quantumTunnel: toy('tunnel'),
    afterFixedStep: () => {
      // A hit opens both gates on step 10 and again on step 300 (after they closed).
      if (steps === 10 || steps === 300) for (const g of gates) builder.openGate(g)
      perTick.push(hash(log))
      log.length = 0
    },
  })
  const controller = new GamePhysicsController(host)
  let guard = 0
  while (steps < ticks && guard++ < ticks * 10) controller.stepPhysics(null, null, null, null)
  return perTick.slice(0, ticks)
}

describe('toys on the sim clock (#522)', () => {
  it('30 Hz and 144 Hz render rates give the same per-step toy commands', () => {
    const slow = run(30, 360)
    const fast = run(144, 360)
    expect(slow).toHaveLength(360)
    expect(fast).toEqual(slow)
  })

  it('the gate pose is a function of its sim state', () => {
    const state = gateState({} as PhysicsBody, 'rotate')
    state.openRotation = new Vector3(0, 0.3 + Math.PI / 2, 0)
    state.isOpen = true
    state.openTimer = 0.25
    expect(movingGatePose(state).rotation.y).toBeCloseTo(0.3 + Math.PI / 4)
    state.openTimer = 2
    expect(movingGatePose(state).rotation.y).toBeCloseTo(0.3 + Math.PI / 2)
    state.isOpen = false
    expect(movingGatePose(state)).toEqual({ position: { x: 1, y: 0.5, z: -2 }, rotation: { x: 0, y: 0.3, z: 0 } })
  })
})
