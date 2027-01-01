import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder'
import { Quaternion } from '@babylonjs/core/Maths/math.vector'
import type { Material } from '@babylonjs/core/Materials/material'
import type { Mesh } from '@babylonjs/core/Meshes/mesh'
import type { Scene } from '@babylonjs/core/scene'
import { parseHexColor } from '../core/color'
import type { PhysicsApi, PhysicsBody, PhysicsWorldSink } from '../core/physics-api'
import { getMaterialLibrary } from '../materials'
import type { MagnetSpec } from '../table/magnet-bank'
import type { TargetSpec } from '../table/target-bank'
import {
  authorPlayfieldMagnet,
  authorPlayfieldTarget,
  authorPlayfieldWall,
  magnetSpecOf,
  PLAYFIELD_TARGET,
  PLAYFIELD_WALL,
  playfieldMagnets,
  playfieldTargets,
  playfieldWalls,
  targetSpecOf,
  wallPose,
  type TablePlayfield,
  type WallPose,
} from '../table/playfield'

const DEFAULT_WALL_COLOR = '#00ffff'
const DEFAULT_TARGET_COLOR = '#ffd700'
const DEFAULT_MAGNET_COLOR = '#ff7a00'
/** Walls are drawn as low rails: the collider reaches higher, but a ball behind one stays visible. */
const WALL_MESH_TOP = 0.45
const TARGET_MESH_TOP = 0.6
/** A downed target's top edge: a dark strip on the deck (drawn at y = -1) marks where it stands. */
const TARGET_DOWN_TOP = -0.8
/** A magnet is a ring let into the deck, which a held ball sits inside. */
const MAGNET_RING = { diameter: 1.5, thickness: 0.14, y: -0.95 }
/** How much of its colour a downed target, or a magnet that is off, keeps. */
const SPENT_GLOW = 0.12

interface PlayfieldBinding {
  mesh: Mesh
  rigidBody: PhysicsBody
}

interface Look {
  lit: Material
  spent: Material
}

/** How a target's mesh looks standing and downed. */
interface TargetLook extends Look {
  upY: number
}

const dimmed = (hex: string): string => {
  const { r, g, b } = parseHexColor(hex)
  return `#${[r, g, b].map((c) => Math.round(c * SPENT_GLOW).toString(16).padStart(2, '0')).join('')}`
}

/**
 * Meshes of a machine playfield's elements (#658) that are neither bumpers nor pins; the colliders
 * come from `src/table/playfield.ts`, as on the headless table.
 */
export class PlayfieldBuilder {
  private meshes: Mesh[] = []
  private bodies: PhysicsBody[] = []
  private readonly looks = new Map<Mesh, TargetLook>()
  private readonly magnetLooks = new Map<Mesh, Look>()

  constructor(
    private readonly scene: Scene,
    private readonly world: PhysicsWorldSink,
    private readonly api: PhysicsApi,
  ) {}

  createWalls(playfield: TablePlayfield): PlayfieldBinding[] {
    const matLib = getMaterialLibrary(this.scene)
    return playfieldWalls(playfield).map((wall) => {
      const pose = wallPose(wall.from, wall.to)
      const mesh = this.createPlate('playfieldWall', pose, WALL_MESH_TOP, PLAYFIELD_WALL.thickness)
      mesh.material = matLib.getEnergyMaterial(wall.color ?? DEFAULT_WALL_COLOR)
      return this.bind(mesh, authorPlayfieldWall(this.world, this.api, pose))
    })
  }

  createTargets(playfield: TablePlayfield): Array<{ binding: PlayfieldBinding; spec: TargetSpec }> {
    return playfieldTargets(playfield).map((target) => {
      const pose = wallPose(target.from, target.to)
      const mesh = this.createPlate('playfieldTarget', pose, TARGET_MESH_TOP, PLAYFIELD_TARGET.thickness)
      const look = { upY: mesh.position.y, ...this.look(target.color ?? DEFAULT_TARGET_COLOR) }
      mesh.material = look.lit
      this.looks.set(mesh, look)
      return { binding: this.bind(mesh, authorPlayfieldTarget(this.world, this.api, pose)), spec: targetSpecOf(target) }
    })
  }

  /** The rings, dark. `rigidBody` is null where the engine has no force fields: that magnet never lights. */
  createMagnets(playfield: TablePlayfield): Array<{ mesh: Mesh; rigidBody: PhysicsBody | null; spec: MagnetSpec }> {
    return playfieldMagnets(playfield).map((magnet) => {
      const { diameter, thickness, y } = MAGNET_RING
      const mesh = MeshBuilder.CreateTorus('playfieldMagnet', { diameter, thickness, tessellation: 40 }, this.scene)
      mesh.position.set(magnet.x, y, magnet.z)
      const look = this.look(magnet.color ?? DEFAULT_MAGNET_COLOR)
      mesh.material = look.spent
      this.magnetLooks.set(mesh, look)
      this.meshes.push(mesh)
      const rigidBody = authorPlayfieldMagnet(this.world, magnet)
      if (rigidBody) this.bodies.push(rigidBody)
      return { mesh, rigidBody, spec: magnetSpecOf(magnet) }
    })
  }

  /** Light a magnet's ring while it pulls (a material swap, as for a target: see `showTarget`). */
  showMagnet(mesh: Mesh, on: boolean): void {
    const look = this.magnetLooks.get(mesh)
    if (look) mesh.material = on ? look.lit : look.spent
  }

  /**
   * Stand a target up, lit, or sink it into the deck, spent. The material swap is also what thaws the
   * frozen active-mesh list (`RenderStateWatcher` hashes it), so a target changes look while the
   * static scene is frozen. The body is fixed: pose sync never writes these meshes.
   */
  showTarget(mesh: Mesh, up: boolean): void {
    const look = this.looks.get(mesh)
    if (!look) return
    mesh.material = up ? look.lit : look.spent
    mesh.position.y = up ? look.upY : look.upY - (TARGET_MESH_TOP - TARGET_DOWN_TOP)
  }

  dispose(): void {
    for (const body of this.bodies) {
      if (this.world.getRigidBody(body.handle)) this.world.removeRigidBody(body)
    }
    this.bodies = []
    for (const mesh of this.meshes) {
      if (!mesh.isDisposed()) mesh.dispose()
    }
    this.meshes = []
    this.looks.clear()
    this.magnetLooks.clear()
  }

  private look(color: string): Look {
    const matLib = getMaterialLibrary(this.scene)
    return { lit: matLib.getEnergyMaterial(color), spent: matLib.getEnergyMaterial(dimmed(color)) }
  }

  private createPlate(name: string, pose: WallPose, top: number, thickness: number): Mesh {
    const bottom = PLAYFIELD_WALL.y - PLAYFIELD_WALL.height / 2
    const mesh = MeshBuilder.CreateBox(name, { width: pose.length, height: top - bottom, depth: thickness }, this.scene)
    mesh.position.set(pose.center.x, (top + bottom) / 2, pose.center.z)
    mesh.rotationQuaternion = new Quaternion(pose.rotation.x, pose.rotation.y, pose.rotation.z, pose.rotation.w)
    return mesh
  }

  private bind(mesh: Mesh, rigidBody: PhysicsBody): PlayfieldBinding {
    this.meshes.push(mesh)
    this.bodies.push(rigidBody)
    return { mesh, rigidBody }
  }
}
