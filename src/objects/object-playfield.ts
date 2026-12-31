import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder'
import { Quaternion } from '@babylonjs/core/Maths/math.vector'
import type { Material } from '@babylonjs/core/Materials/material'
import type { Mesh } from '@babylonjs/core/Meshes/mesh'
import type { Scene } from '@babylonjs/core/scene'
import { parseHexColor } from '../core/color'
import type { PhysicsApi, PhysicsBody, PhysicsWorldSink } from '../core/physics-api'
import { getMaterialLibrary } from '../materials'
import type { TargetSpec } from '../table/target-bank'
import {
  authorPlayfieldTarget,
  authorPlayfieldWall,
  PLAYFIELD_TARGET,
  PLAYFIELD_WALL,
  playfieldTargets,
  playfieldWalls,
  targetSpecOf,
  wallPose,
  type TablePlayfield,
  type WallPose,
} from '../table/playfield'

const DEFAULT_WALL_COLOR = '#00ffff'
const DEFAULT_TARGET_COLOR = '#ffd700'
/** Walls are drawn as low rails: the collider reaches higher, but a ball behind one stays visible. */
const WALL_MESH_TOP = 0.45
const TARGET_MESH_TOP = 0.6
/** A downed target's top edge: a dark strip on the deck (drawn at y = -1) marks where it stands. */
const TARGET_DOWN_TOP = -0.8
/** How much of its colour a downed target keeps. */
const SPENT_GLOW = 0.12

interface PlayfieldBinding {
  mesh: Mesh
  rigidBody: PhysicsBody
}

/** How a target's mesh looks standing and downed. */
interface TargetLook {
  upY: number
  lit: Material
  spent: Material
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
    const matLib = getMaterialLibrary(this.scene)
    return playfieldTargets(playfield).map((target) => {
      const pose = wallPose(target.from, target.to)
      const mesh = this.createPlate('playfieldTarget', pose, TARGET_MESH_TOP, PLAYFIELD_TARGET.thickness)
      const color = target.color ?? DEFAULT_TARGET_COLOR
      const look = { upY: mesh.position.y, lit: matLib.getEnergyMaterial(color), spent: matLib.getEnergyMaterial(dimmed(color)) }
      mesh.material = look.lit
      this.looks.set(mesh, look)
      return { binding: this.bind(mesh, authorPlayfieldTarget(this.world, this.api, pose)), spec: targetSpecOf(target) }
    })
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
