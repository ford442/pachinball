import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder'
import { Quaternion } from '@babylonjs/core/Maths/math.vector'
import type { Mesh } from '@babylonjs/core/Meshes/mesh'
import type { Scene } from '@babylonjs/core/scene'
import type { PhysicsApi, PhysicsBody, PhysicsWorldSink } from '../core/physics-api'
import type { PhysicsBinding } from '../game-elements/types'
import { getMaterialLibrary } from '../materials'
import { authorPlayfieldWall, PLAYFIELD_WALL, playfieldWalls, wallPose, type TablePlayfield } from '../table/playfield'

const DEFAULT_WALL_COLOR = '#00ffff'
/** Walls are drawn as low rails: the collider reaches higher, but a ball behind one stays visible. */
const WALL_MESH_TOP = 0.45

/**
 * Meshes of a machine playfield's elements (#658) that are neither bumpers nor pins; the colliders
 * come from `src/table/playfield.ts`, as on the headless table.
 */
export class PlayfieldBuilder {
  private meshes: Mesh[] = []
  private bodies: PhysicsBody[] = []

  constructor(
    private readonly scene: Scene,
    private readonly world: PhysicsWorldSink,
    private readonly api: PhysicsApi,
  ) {}

  createWalls(playfield: TablePlayfield): { bindings: PhysicsBinding[]; meshes: Mesh[] } {
    const matLib = getMaterialLibrary(this.scene)
    const bottom = PLAYFIELD_WALL.y - PLAYFIELD_WALL.height / 2
    const bindings: PhysicsBinding[] = []
    const meshes: Mesh[] = []
    for (const wall of playfieldWalls(playfield)) {
      const pose = wallPose(wall.from, wall.to)
      const mesh = MeshBuilder.CreateBox('playfieldWall', { width: pose.length, height: WALL_MESH_TOP - bottom, depth: PLAYFIELD_WALL.thickness }, this.scene)
      mesh.position.set(pose.center.x, (WALL_MESH_TOP + bottom) / 2, pose.center.z)
      mesh.rotationQuaternion = new Quaternion(pose.rotation.x, pose.rotation.y, pose.rotation.z, pose.rotation.w)
      mesh.material = matLib.getEnergyMaterial(wall.color ?? DEFAULT_WALL_COLOR)

      const body = authorPlayfieldWall(this.world, this.api, pose)
      bindings.push({ mesh, rigidBody: body })
      meshes.push(mesh)
      this.meshes.push(mesh)
      this.bodies.push(body)
    }
    return { bindings, meshes }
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
  }
}
