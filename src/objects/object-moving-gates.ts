import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial'
import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import { Mesh } from '@babylonjs/core/Meshes/mesh'
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder'
import { TransformNode } from '@babylonjs/core/Meshes/transformNode'
import { Scene } from '@babylonjs/core/scene'
import type { PhysicsApi, PhysicsBody, PhysicsWorldSink } from '../core/physics-api'
import { COLLISION_GROUP_PRESETS } from '../game-elements/physics'
import { OBSTACLE_ZONE_FOOTPRINTS } from '../table/table-colliders'
import { getMaterialLibrary } from '../materials'
import type { PhysicsBinding } from '../game-elements/types'
import { INTENSITY, PALETTE, QualityTier, color, emissive } from '../game-elements/visual-language'
import type { EventBus } from '../core/event-bus'
import { ObstacleEventBusIntegration } from '../game-elements/obstacle-eventbus-integration'
import type { ZoneTriggerSystem } from '../game-elements/zone-trigger-system'

export type GateAnimationType = 'slide' | 'rotate' | 'lift'

export interface MovingGateState {
  mesh: Mesh
  collideMesh: Mesh
  body: PhysicsBody
  isOpen: boolean
  openTimer: number
  openDuration: number
  animationType: GateAnimationType
  animationProgress: number
  basePosition: Vector3
  baseRotation: Vector3
  openPosition?: Vector3
  openRotation?: Vector3
  slideAxis: 'x' | 'y' | 'z'
  slideDistance: number
  gateColor: string
  hitTime: number
}

/** Seconds a gate takes to reach its open pose. */
const GATE_OPEN_SECONDS = 0.5

type Vec3 = { x: number; y: number; z: number }

/**
 * The gate's pose (position + Euler rotation) for its current sim state: base when closed, a
 * linear blend toward the open pose over {@link GATE_OPEN_SECONDS} of `openTimer` when open.
 * Depends on sim state only, never on the root node the renderer draws (#522).
 */
export function movingGatePose(
  state: Pick<MovingGateState, 'isOpen' | 'openTimer' | 'animationType' | 'basePosition' | 'baseRotation' | 'openPosition' | 'openRotation'>,
): { position: Vec3; rotation: Vec3 } {
  const b = state.basePosition
  const r = state.baseRotation
  const position = { x: b.x, y: b.y, z: b.z }
  const rotation = { x: r.x, y: r.y, z: r.z }
  if (!state.isOpen) return { position, rotation }
  const progress = Math.min(state.openTimer / GATE_OPEN_SECONDS, 1.0)
  if (state.animationType === 'rotate') {
    if (state.openRotation) rotation.y = r.y + (state.openRotation.y - r.y) * progress
  } else if (state.openPosition) {
    const o = state.openPosition
    position.x = b.x + (o.x - b.x) * progress
    position.y = b.y + (o.y - b.y) * progress
    position.z = b.z + (o.z - b.z) * progress
  }
  return { position, rotation }
}

export class MovingGateBuilder {
  private scene: Scene
  private world: PhysicsWorldSink
  private rapier: PhysicsApi
  private matLib: ReturnType<typeof getMaterialLibrary>
  private eventBus: ObstacleEventBusIntegration | null = null
  private zoneTriggerSystem: ZoneTriggerSystem | null = null
  private meshes: Mesh[] = []
  private bodies: PhysicsBody[] = []
  private nodes: TransformNode[] = []
  private qualityTier: QualityTier
  private registeredZoneIds: string[] = []
  private effectIntensity = 1.0

  constructor(
    scene: Scene,
    world: PhysicsWorldSink,
    rapier: PhysicsApi,
    qualityTier: QualityTier = QualityTier.MEDIUM,
  ) {
    this.scene = scene
    this.world = world
    this.rapier = rapier
    this.matLib = getMaterialLibrary(scene)
    this.qualityTier = qualityTier
  }

  /**
   * Set EventBus for emitting gate events
   */
  setEventBus(eventBus: EventBus | null): void {
    this.eventBus = eventBus ? new ObstacleEventBusIntegration(eventBus) : null
  }

  /**
   * Set ZoneTriggerSystem for registering gate hitbox regions
   */
  setZoneTriggerSystem(zoneTriggerSystem: ZoneTriggerSystem | null): void {
    this.zoneTriggerSystem = zoneTriggerSystem
  }

  /** Accessibility effectIntensity multiplier (0..1). Clamps hit-flash luminance. */
  setEffectIntensity(value: number): void {
    this.effectIntensity = Math.max(0, Math.min(1, value))
  }

  /**
   * Create a moving gate
   */
  createMovingGate(
    x: number,
    z: number,
    colorHex: string = PALETTE.CYAN,
    scale: number = 1.0,
    animationType: GateAnimationType = 'slide',
    width: number = 2.0,
    height: number = 1.5
  ): { state: MovingGateState; bindings: PhysicsBinding[] } {
    const bindings: PhysicsBinding[] = []

    const gateRoot = new TransformNode('gateRoot', this.scene)
    gateRoot.position.set(x, 0.75 * scale, z)
    this.nodes.push(gateRoot)

    // Main gate mesh (wall/barrier)
    const gateMesh = MeshBuilder.CreateBox('gateMesh', {
      width: width * scale,
      height: height * scale,
      depth: 0.2 * scale
    }, this.scene)

    gateMesh.parent = gateRoot
    gateMesh.material = this.matLib.getEnhancedBumperBodyMaterial(colorHex)

    // Collision mesh (updates with animation) — skip visible collision mesh on LOW, use gateMesh directly
    let collideMesh: Mesh
    if (this.qualityTier === QualityTier.LOW) {
      collideMesh = gateMesh
    } else {
      collideMesh = MeshBuilder.CreateBox('gateCollider', {
        width: width * scale,
        height: height * scale,
        depth: 0.2 * scale
      }, this.scene)

      collideMesh.parent = gateRoot
      collideMesh.isVisible = false
    }

    // Physics body - gate barrier
    const body = this.world.createRigidBody(
      this.rapier.RigidBodyDesc.kinematicPositionBased().setTranslation(x, 0.75 * scale, z)
    )

    // Collider for gate
    this.world.createCollider(
      this.rapier.ColliderDesc.cuboid(width * scale / 2, height * scale / 2, 0.1 * scale)
        .setRestitution(0.6)
        .setFriction(0.3)
        .setCollisionGroups(COLLISION_GROUP_PRESETS.GATE)
        .setActiveEvents(this.rapier.ActiveEvents.COLLISION_EVENTS),
      body
    )

    const basePos = new Vector3(gateRoot.position.x, gateRoot.position.y, gateRoot.position.z)
    const baseRot = new Vector3(gateRoot.rotation.x, gateRoot.rotation.y, gateRoot.rotation.z)

    const state: MovingGateState = {
      mesh: gateMesh,
      collideMesh,
      body,
      isOpen: false,
      openTimer: 0,
      openDuration: 3.0, // Open for 3 seconds
      animationType,
      animationProgress: 0,
      basePosition: basePos,
      baseRotation: baseRot,
      slideAxis: 'y',
      slideDistance: 1.5 * scale,
      gateColor: colorHex,
      hitTime: 0,
    }

    bindings.push({ mesh: gateRoot, rigidBody: body })

    this.meshes.push(gateMesh)
    if (collideMesh !== gateMesh) this.meshes.push(collideMesh)
    this.bodies.push(body)

    // Register with ZoneTriggerSystem
    if (this.zoneTriggerSystem) {
      const zoneId = `gate-zone-${body.handle.toString()}`
      this.zoneTriggerSystem.registerObstacleZone(zoneId, OBSTACLE_ZONE_FOOTPRINTS.gate(x, z, scale, width, height), { color: colorHex, type: 'gate' })
      this.registeredZoneIds.push(zoneId)
    }

    return { state, bindings }
  }

  /**
   * Open the gate with animation
   */
  openGate(state: MovingGateState, duration: number = 0.5): void {
    state.isOpen = true
    state.openTimer = 0
    state.openDuration = 3.0 // Stay open for 3 seconds
    state.hitTime = 0.2

    // Emit events
    if (this.eventBus) {
      const pos = state.mesh.getAbsolutePosition()
      this.eventBus.emitGateTriggered(state.body.handle.toString(), { x: pos.x, y: pos.y, z: pos.z })
      this.eventBus.emitGateOpened(state.body.handle.toString(), state.openDuration)
      this.eventBus.emitGateStateChanged(state.body.handle.toString(), true)
      this.eventBus.emitPointsAwarded(25, 'gate-opened', { x: pos.x, y: pos.y, z: pos.z })
      this.eventBus.emitPlaySound('gate-open')
    }

    // Animate opening
    this.animateGateOpening(state, duration)
  }

  /**
   * Close the gate with animation
   */
  closeGate(state: MovingGateState, duration: number = 0.5): void {
    state.isOpen = false
    state.animationProgress = 0

    // Emit events
    if (this.eventBus) {
      this.eventBus.emitGateClosed(state.body.handle.toString())
      this.eventBus.emitGateStateChanged(state.body.handle.toString(), false)
    }

    // Animate closing
    this.animateGateClosing(state, duration)
  }

  /**
   * Animate gate opening based on type
   */
   
  private animateGateOpening(state: MovingGateState, _duration?: number): void {
    if (state.animationType === 'slide') {
      // Slide gate up/down based on axis
      let targetX = state.basePosition.x
      let targetY = state.basePosition.y
      let targetZ = state.basePosition.z

      if (state.slideAxis === 'y') {
        targetY += state.slideDistance
      } else if (state.slideAxis === 'x') {
        targetX += state.slideDistance
      } else if (state.slideAxis === 'z') {
        targetZ += state.slideDistance
      }
      state.openPosition = new Vector3(targetX, targetY, targetZ)
    } else if (state.animationType === 'rotate') {
      // Rotate gate open (around Y axis)
      state.openRotation = new Vector3(
        state.baseRotation.x,
        state.baseRotation.y + Math.PI / 2,
        state.baseRotation.z
      )
    } else if (state.animationType === 'lift') {
      // Lift gate up
      state.openPosition = new Vector3(
        state.basePosition.x,
        state.basePosition.y + state.slideDistance,
        state.basePosition.z
      )
    }
  }

  /**
   * Animate gate closing
   */
   
  private animateGateClosing(state: MovingGateState, _duration?: number): void {
    // Back to the base pose on this tick; the mesh follows through the interpolator.
    this.syncGateBody(state)
  }

  /**
   * Update gate animation and timing
   */
  updateGate(state: MovingGateState, dt: number): void {
    // Hit-flash decay over the gate panel material
    if (state.hitTime > 0) {
      state.hitTime -= dt
      const mat = state.mesh.material as PBRMaterial | null
      if (mat) {
        if (state.hitTime > 0) {
          const flash = INTENSITY.BURST * (state.hitTime / 0.2) * this.effectIntensity
          mat.emissiveColor = emissive(state.gateColor, INTENSITY.NORMAL).add(color(PALETTE.WHITE).scale(flash))
        } else {
          state.hitTime = 0
          mat.emissiveColor = emissive(state.gateColor, INTENSITY.ACTIVE)
        }
      }
    }

    if (state.isOpen) {
      state.openTimer += dt
      this.syncGateBody(state)

      // Check if time to close
      if (state.openTimer >= state.openDuration) {
        this.closeGate(state, 0.5)
      }
    } else {
      this.syncGateBody(state)
    }
  }

  /**
   * Set the gate body's kinematic target from the gate's own state (#522). It used to read the
   * pose back from the gate's root node, which the mesh interpolator overwrites every render
   * frame with an alpha-blended pose — so the collider's target depended on the render rate.
   */
  private syncGateBody(state: MovingGateState): void {
    const pose = movingGatePose(state)
    state.body.setNextKinematicTranslation(pose.position)
    state.body.setNextKinematicRotation(this.toQuaternion(pose.rotation))
  }

  private toQuaternion(rotation: Vec3): { x: number; y: number; z: number; w: number } {
    const halfX = rotation.x * 0.5
    const halfY = rotation.y * 0.5
    const halfZ = rotation.z * 0.5
    const sx = Math.sin(halfX)
    const cx = Math.cos(halfX)
    const sy = Math.sin(halfY)
    const cy = Math.cos(halfY)
    const sz = Math.sin(halfZ)
    const cz = Math.cos(halfZ)

    return {
      x: sx * cy * cz - cx * sy * sz,
      y: cx * sy * cz + sx * cy * sz,
      z: cx * cy * sz - sx * sy * cz,
      w: cx * cy * cz + sx * sy * sz,
    }
  }

  /**
   * Return all Rapier rigid bodies created by this builder.
   */
  getBodies(): PhysicsBody[] {
    return this.bodies
  }

  /**
   * Clean up all meshes and physics bodies created by this builder
   */
  dispose(): void {
    for (const mesh of this.meshes) {
      if (!mesh.isDisposed()) {
        mesh.dispose()
      }
    }
    this.meshes = []

    for (const body of this.bodies) {
      this.world.removeRigidBody(body)
    }
    this.bodies = []

    for (const node of this.nodes) {
      if (!node.isDisposed()) {
        node.dispose(true) // doNotRecurse — children already disposed above
      }
    }
    this.nodes = []

    for (const zoneId of this.registeredZoneIds) {
      this.zoneTriggerSystem?.unregisterObstacleZone(zoneId)
    }
    this.registeredZoneIds = []

    this.eventBus = null
    this.zoneTriggerSystem = null
  }
}
