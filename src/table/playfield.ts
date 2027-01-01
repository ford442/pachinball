/**
 * A machine's playfield (`src/schemas/playfield.ts`, #658) as table colliders: what the builders
 * (`GameObjects.rebuildMutableToys`) and the headless replay table author, from the same functions
 * in the same order — bumpers, then the pachinko field, then walls, then targets, then magnets.
 *
 * Everything here is `+ - * /` and `sqrt`, never `sin` / `cos` / `hypot`: a machine's numbers are
 * arbitrary, and a tape recorded in one browser is verified in Node.
 *
 * No Babylon import.
 */

import { COLLISION_GROUP_PRESETS } from '../core/collision-groups'
import { supportsPointPullFields, type PhysicsApi, type PhysicsBody, type PhysicsRotation, type PhysicsWorldSink } from '../core/physics-api'
import type { PinKeepOut } from '../core/pin-field'
import type { FeederKey } from '../cascade/daily-cascade-layout'
import { GameConfig, WASM_PHYSICS } from '../config'
import type { Playfield, PlayfieldElement, RunPlayfield } from '../schemas/playfield'
import { DEFAULT_MAGNET, MAGNET_HOLD_RADIUS, type MagnetSpec } from './magnet-bank'
import type { TargetSpec } from './target-bank'
import { VANILLA_BUMPERS, type BumperSpec, type PlayfieldPins } from './table-colliders'

/** A playfield as authored: a machine's own (with colours) or a tape's (without). */
export type TablePlayfield = Playfield | RunPlayfield

type WallElement = Extract<PlayfieldElement, { kind: 'wall' }>
type TargetElement = Extract<PlayfieldElement, { kind: 'target' }>
type MagnetElement = Extract<PlayfieldElement, { kind: 'magnet' }>

const DEFAULT_BUMPER_SCALE = 1
const DEFAULT_BUMPER_COLOR = '#ffaa00'

/**
 * The playfield as part of a run's rules: presentation dropped, defaults filled, `omit` in one order,
 * so two files that describe the same table hash the same. Undefined when it changes nothing — that
 * machine plays, and hashes as, today's table.
 */
export function runPlayfieldOf(playfield: Playfield | undefined): RunPlayfield | undefined {
  if (!playfield) return undefined
  const omit = [...new Set(playfield.omit ?? [])].sort()
  if (omit.length === 0 && playfield.elements.length === 0) return undefined
  return {
    ...(omit.length > 0 ? { omit } : {}),
    elements: playfield.elements.map(runElementOf),
  }
}

function runElementOf(el: PlayfieldElement): RunPlayfield['elements'][number] {
  if (el.kind === 'bumper') return { kind: el.kind, x: el.x, z: el.z, scale: el.scale ?? DEFAULT_BUMPER_SCALE }
  if (el.kind === 'magnet') {
    return { kind: el.kind, x: el.x, z: el.z, id: el.id, ...magnetNumbers(el) }
  }
  const ends = { from: { x: el.from.x, z: el.from.z }, to: { x: el.to.x, z: el.to.z } }
  if (el.kind === 'wall') return { kind: el.kind, ...ends }
  // Absent names stay absent: canonical JSON has no `undefined`, and a run without them is another run.
  return { kind: el.kind, ...ends, ...(el.id === undefined ? {} : { id: el.id }), ...(el.bank === undefined ? {} : { bank: el.bank }) }
}

const magnetNumbers = (el: MagnetElement) => ({
  radius: el.radius ?? DEFAULT_MAGNET.radius,
  pull: el.pull ?? DEFAULT_MAGNET.pull,
  holdTicks: el.holdTicks ?? DEFAULT_MAGNET.holdTicks,
})

/** The table's bumpers: the vanilla ones unless omitted, then the playfield's own. */
export function playfieldBumpers(playfield: TablePlayfield): BumperSpec[] {
  const own = playfield.elements.flatMap((el): BumperSpec[] =>
    el.kind === 'bumper'
      ? [{ x: el.x, z: el.z, scale: el.scale ?? DEFAULT_BUMPER_SCALE, color: ('color' in el ? el.color : undefined) ?? DEFAULT_BUMPER_COLOR }]
      : [],
  )
  return playfield.omit?.includes('bumpers') ? own : [...VANILLA_BUMPERS, ...own]
}

/** Which feeders are in play: all of them unless omitted (null, as on today's table). */
export function playfieldFeeders(playfield: TablePlayfield): Record<FeederKey, boolean> | null {
  const on = (key: FeederKey) => !playfield.omit?.includes(key)
  const flags = {
    magSpin: on('magSpin'),
    nanoLoom: on('nanoLoom'),
    prismCore: on('prismCore'),
    gaussCannon: on('gaussCannon'),
    quantumTunnel: on('quantumTunnel'),
  }
  return Object.values(flags).every(Boolean) ? null : flags
}

export function playfieldWalls(playfield: TablePlayfield): WallElement[] {
  return playfield.elements.filter((el): el is WallElement => el.kind === 'wall')
}

export function playfieldTargets(playfield: TablePlayfield): TargetElement[] {
  return playfield.elements.filter((el): el is TargetElement => el.kind === 'target')
}

export function playfieldMagnets(playfield: TablePlayfield): MagnetElement[] {
  return playfield.elements.filter((el): el is MagnetElement => el.kind === 'magnet')
}

// ---------------------------------------------------------------------------
// The pachinko field around the elements
// ---------------------------------------------------------------------------

/** Gap between an element's surface and the nearest pin centre: a ball, a pin and some air. */
const PIN_CLEARANCE = 0.7
/** A wall or target is cleared in steps this long: one box around a long diagonal would empty half the field. */
const WALL_CLEAR_STEP = 1

const box = (x0: number, z0: number, x1: number, z1: number, margin: number): PinKeepOut => ({
  minX: Math.min(x0, x1) - margin,
  maxX: Math.max(x0, x1) + margin,
  minZ: Math.min(z0, z1) - margin,
  maxZ: Math.max(z0, z1) + margin,
})

export function playfieldPins(playfield: TablePlayfield): PlayfieldPins {
  const keepOuts: PinKeepOut[] = []
  for (const el of playfield.elements) {
    if (el.kind === 'bumper') {
      keepOuts.push(box(el.x, el.z, el.x, el.z, 0.4 * (el.scale ?? DEFAULT_BUMPER_SCALE) + PIN_CLEARANCE))
      continue
    }
    // Clear of pins as far as a ball is held; what it is pulled through on the way in is the machine's choice.
    if (el.kind === 'magnet') {
      keepOuts.push(box(el.x, el.z, el.x, el.z, MAGNET_HOLD_RADIUS + PIN_CLEARANCE))
      continue
    }
    const dx = el.to.x - el.from.x
    const dz = el.to.z - el.from.z
    const steps = Math.ceil(Math.sqrt(dx * dx + dz * dz) / WALL_CLEAR_STEP)
    const at = (i: number) => ({ x: el.from.x + (dx * i) / steps, z: el.from.z + (dz * i) / steps })
    for (let i = 0; i < steps; i++) {
      const a = at(i)
      const b = at(i + 1)
      const { thickness } = el.kind === 'target' ? PLAYFIELD_TARGET : PLAYFIELD_WALL
      keepOuts.push(box(a.x, a.z, b.x, b.z, thickness / 2 + PIN_CLEARANCE))
    }
  }
  return { omit: playfield.omit?.includes('pins') ?? false, keepOuts }
}

// ---------------------------------------------------------------------------
// Walls, targets and magnets
// ---------------------------------------------------------------------------

/** A playfield wall's cross-section: from just under the deck to well above a ball. */
export const PLAYFIELD_WALL = { thickness: 0.2, height: 2.5, y: 0.5 } as const

export interface WallPose {
  center: { x: number; y: number; z: number }
  length: number
  rotation: PhysicsRotation
}

/**
 * The box of a wall between two endpoints: its long side is local x, turned about y. The half-angle
 * comes from the direction by `cos(θ/2) = √((1 + cos θ) / 2)`; the wall is flipped to point along +x
 * first (a box is the same turned around), which keeps the divisor at least √½.
 */
export function wallPose(from: { x: number; z: number }, to: { x: number; z: number }): WallPose {
  const flip = to.x < from.x
  const dx = flip ? from.x - to.x : to.x - from.x
  const dz = flip ? from.z - to.z : to.z - from.z
  const length = Math.sqrt(dx * dx + dz * dz)
  const w = Math.sqrt((1 + dx / length) / 2)
  return {
    center: { x: (from.x + to.x) / 2, y: PLAYFIELD_WALL.y, z: (from.z + to.z) / 2 },
    length,
    // A turn of θ about +y takes +x to (cos θ, 0, −sin θ).
    rotation: { x: 0, y: -dz / length / (2 * w), z: 0, w },
  }
}

/**
 * A target's plate, on a wall's line and height. Thicker than a wall: it is struck head-on, and a
 * ball it stands up under is pushed out by its nearest face. It gives the ball back softly, as a
 * plate that falls away does.
 */
export const PLAYFIELD_TARGET = { thickness: 0.3, restitution: 0.3 } as const

export function authorPlayfieldTarget(world: PhysicsWorldSink, api: PhysicsApi, pose: WallPose): PhysicsBody {
  const body = world.createRigidBody(
    api.RigidBodyDesc.fixed()
      .setTranslation(pose.center.x, pose.center.y, pose.center.z)
      .setRotation(pose.rotation),
  )
  world.createCollider(
    api.ColliderDesc.cuboid(pose.length / 2, PLAYFIELD_WALL.height / 2, PLAYFIELD_TARGET.thickness / 2)
      .setRestitution(PLAYFIELD_TARGET.restitution)
      .setFriction(GameConfig.ball.friction)
      .setCollisionGroups(COLLISION_GROUP_PRESETS.TARGET)
      .setActiveEvents(api.ActiveEvents.COLLISION_EVENTS),
    body,
  )
  return body
}

/** A target element as `TargetBank` keeps it. */
export const targetSpecOf = (el: TargetElement): TargetSpec => ({ id: el.id, bank: el.bank, drops: true })

export function authorPlayfieldWall(world: PhysicsWorldSink, api: PhysicsApi, pose: WallPose): PhysicsBody {
  const body = world.createRigidBody(
    api.RigidBodyDesc.fixed()
      .setTranslation(pose.center.x, pose.center.y, pose.center.z)
      .setRotation(pose.rotation),
  )
  world.createCollider(
    api.ColliderDesc.cuboid(pose.length / 2, PLAYFIELD_WALL.height / 2, PLAYFIELD_WALL.thickness / 2)
      .setFriction(GameConfig.ball.friction)
      .setCollisionGroups(COLLISION_GROUP_PRESETS.WALL),
    body,
  )
  return body
}

/**
 * How every magnet catches, whatever its reach and pull. Two thirds of the radius pull at full strength
 * and the rest fades in; the braking stops a ball that crosses the middle at table speed.
 */
const PLAYFIELD_MAGNET = { falloffSlope: 3, damping: 10 } as const
/** The centre of a resting ball: balls roll on the C++ ground plane, above the deck that is drawn. */
const REST_Y = WASM_PHYSICS.tunables.groundPlane.distance + GameConfig.ball.radius

/** A magnet element as `MagnetBank` keeps it. */
export const magnetSpecOf = (el: MagnetElement): MagnetSpec => ({
  id: el.id,
  center: { x: el.x, y: REST_Y, z: el.z },
  holdTicks: magnetNumbers(el).holdTicks,
})

/** The magnet's pull, as a body that owns one C++ force field. Null on an engine without fields (Rapier): a dead magnet. */
export function authorPlayfieldMagnet(world: PhysicsWorldSink, el: MagnetElement): PhysicsBody | null {
  if (!supportsPointPullFields(world)) return null
  const { radius, pull } = magnetNumbers(el)
  return world.createPointPullField({
    center: magnetSpecOf(el).center,
    radius,
    strength: pull * PLAYFIELD_MAGNET.falloffSlope,
    maxPull: pull,
    damping: PLAYFIELD_MAGNET.damping,
  })
}
