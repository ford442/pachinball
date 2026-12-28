/**
 * Track Builder Base Class
 * 
 * Provides the foundation for building adventure mode tracks with physics and visuals.
 */

import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial'
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial'
import { Color3 } from '@babylonjs/core/Maths/math.color'
import { Vector3, Quaternion } from '@babylonjs/core/Maths/math.vector'
import { Mesh } from '@babylonjs/core/Meshes/mesh'
import { Scene } from '@babylonjs/core/scene'
import { ADVENTURE_GRAVITY } from '../core/collision-groups'
import type { PhysicsApi, PhysicsBody, PhysicsWorldSink } from '../core/physics-api'
import type {
  AdventureCallback,
  GravityWell,
  DampingZone,
  KinematicBinding,
  AnimatedObstacle,
  ConveyorZone,
  ChromaGate,
} from './adventure-types'
import {
  GROUP_UNIVERSAL,
  MASK_RED,
  MASK_GREEN,
  MASK_BLUE,
} from './adventure-types'
import type { TrackInfo } from './adventure-track-progression'
import type { TrackMaterialRole } from './track-theme-profiles'
import {
  createThemedTrackMaterial,
  createTrackMaterial,
  createTrackPBRMaterial,
} from './track-materials'
import {
  applyBallImpulse,
  testSensorOverlap,
  type AdventurePhysicsBridge,
} from './track-physics-bridge'
import * as primitives from './track-primitives'
import * as wells from './track-primitives-wells'
import type { TrackPrimitiveContext } from './track-primitives'
import { COLLISION_GROUP_PRESETS } from '../game-elements/physics'
import type { AdventureColliderDesc } from './track-collider-descriptors'
import { TrackColliderEmitter, type EmittedCollider } from './track-collider-emitter'
import type { TrackDefinition } from '../schemas/track'
import { compileTrackDefinition, type TrackCursor } from './track-compiler'
import type { TrackBuilderApi } from './track-builder-api'

const RAPIER_DEFAULT_COLLISION_GROUPS = 0xFFFFFFFF

export abstract class TrackBuilder {
  protected scene: Scene
  protected world: PhysicsWorldSink
  protected rapier: PhysicsApi

  // State Management
  protected adventureTrack: Mesh[] = []
  protected materials: (StandardMaterial | PBRMaterial)[] = []
  protected adventureBodies: PhysicsBody[] = []
  protected kinematicBindings: KinematicBinding[] = []
  protected animatedObstacles: AnimatedObstacle[] = []
  protected conveyorZones: ConveyorZone[] = []
  protected gravityWells: GravityWell[] = []
  protected dampingZones: DampingZone[] = []
  protected chromaGates: ChromaGate[] = []
  protected adventureSensor: PhysicsBody | null = null
  protected resetSensors: PhysicsBody[] = []
  protected adventureActive = false
  protected currentStartPos: Vector3 = Vector3.Zero()
  protected timeAccumulator = 0
  protected currentBallMesh: Mesh | null = null

  /**
   * Records every collider this track emits and realises it on Rapier.
   * The recorded list is the single source the C++ adventure exporter walks
   * (see src/game/physics/wasm-adventure-export.ts).
   */
  protected colliders: TrackColliderEmitter

  /**
   * Rapier geometry this track built outside the descriptor path (today only
   * prism-pathway's convex hull). A track with any of these can never be
   * fully exported to C++, whatever its descriptors say.
   */
  protected unexportedColliders: string[] = []

  /**
   * Bumped every time the track's collider set changes (a build or a
   * teardown). The C++ adventure exporter watches this to know when to
   * rewrite its static scene.
   */
  private colliderEpoch = 0

  /** Table gravity captured before a track's own is applied. */
  private storedGravity: { x: number; y: number; z: number } | null = null

  /** Campaign catalog info for the currently active track; null for free-roam. */
  protected currentTrackInfo: TrackInfo | null = null

  /**
   * Builder-defined exit portal position, stored by addExitPortal().
   * AdventureMode.activateExitPortal() will use this when set, falling back
   * to a generic formula when null.
   */
  protected portalPosition: Vector3 | null = null

  // Communication
  protected onEvent: AdventureCallback | null = null

  /** See `AdventurePhysicsBridge`. Unset, zone effects fall back to Rapier. */
  private physicsBridge: AdventurePhysicsBridge | null = null

  /** Install (or clear, with null) the WASM-backed overlap/impulse bridge. */
  setPhysicsBridge(bridge: AdventurePhysicsBridge | null): void {
    this.physicsBridge = bridge
  }

  /** True when `ball` currently overlaps `sensorBody`'s trigger volume. */
  protected testSensorOverlap(sensorBody: PhysicsBody, ball: PhysicsBody): boolean {
    return testSensorOverlap(this.physicsBridge, this.world, sensorBody, ball)
  }

  /** Apply a world-space impulse to a ball, on whichever engine owns it. */
  protected applyBallImpulse(ball: PhysicsBody, x: number, y: number, z: number): void {
    applyBallImpulse(this.physicsBridge, ball, x, y, z)
  }

  constructor(scene: Scene, world: PhysicsWorldSink, rapier: PhysicsApi) {
    this.scene = scene
    this.world = world
    this.rapier = rapier
    this.colliders = new TrackColliderEmitter(world, rapier)
  }

  /** Collider descriptors emitted by the currently-built track. */
  getColliderDescriptors(): readonly AdventureColliderDesc[] {
    return this.colliders.list()
  }

  /** Monotonic id of the current collider set; changes on build and teardown. */
  getColliderEpoch(): number {
    return this.colliderEpoch
  }

  /** The Rapier body a descriptor was realised as, for C++ handle mapping. */
  getBodyForDescriptor(index: number): PhysicsBody | null {
    return this.colliders.bodyForDescriptor(index)
  }

  /**
   * Emit one collider for this track: recorded as a descriptor and realised
   * as a Rapier body. Track modules call this instead of building
   * `rapier.ColliderDesc` inline, so the same geometry can be replayed into
   * the C++ engine.
   */
  emitCollider(desc: AdventureColliderDesc): EmittedCollider {
    this.colliderEpoch++
    return this.colliders.emit(desc)
  }

  /**
   * Emit a body-less descriptor (a C++ force field). Recorded for the C++
   * exporter only — a Rapier world has no force fields.
   */
  emitField(desc: AdventureColliderDesc): number {
    this.colliderEpoch++
    return this.colliders.emitField(desc)
  }

  /**
   * Drop an emitted body's colliders from the descriptor list before the body
   * is removed from the Rapier world, so the C++ export stops carrying them.
   */
  retireEmittedBody(body: PhysicsBody): void {
    if (this.colliders.retireBody(body)) this.colliderEpoch++
  }

  /**
   * Declare that this track built a Rapier collider the descriptor path does
   * not cover, so the C++ adventure gate knows the export is incomplete.
   */
  markUnexportedCollider(reason: string): void {
    this.colliderEpoch++
    this.unexportedColliders.push(reason)
  }

  /** Reasons this track cannot be fully exported to C++; empty when it can. */
  getUnexportedColliders(): readonly string[] {
    return this.unexportedColliders
  }

  /** Drop the previous track's descriptors (called from clearTrack). */
  protected resetTrackColliders(): void {
    this.colliderEpoch++
    this.colliders.clear()
    this.unexportedColliders = []
  }

  /**
   * Emit an extra, body-local collider on an already-emitted body. Accepts
   * either the handle emitCollider() returned or the raw Rapier body.
   */
  attachCollider(parent: EmittedCollider | PhysicsBody, desc: AdventureColliderDesc): void {
    this.colliderEpoch++
    this.colliders.attach(parent, desc)
  }

  /**
   * Registers a callback listener to handle story events in the main Game class.
   */
  setEventListener(callback: AdventureCallback): void {
    this.onEvent = callback
  }

  /**
   * Every Rapier body this track owns — structure plus each sensor family.
   *
   * Deduplicated, because a body can be reachable through more than one list
   * (a bucket contributes both its floor and its goal sensor). This is the
   * single enumeration of the track's physics footprint, used both to stamp
   * collision groups and to export the track into the WASM world.
   */
  collectTrackBodies(): PhysicsBody[] {
    const bodies = new Set<PhysicsBody>()

    for (const body of this.adventureBodies) {
      bodies.add(body)
    }
    if (this.adventureSensor) {
      bodies.add(this.adventureSensor)
    }
    for (const body of this.resetSensors) {
      bodies.add(body)
    }
    for (const zone of this.conveyorZones) {
      bodies.add(zone.sensor)
    }
    for (const well of this.gravityWells) {
      bodies.add(well.sensor)
    }
    for (const zone of this.dampingZones) {
      bodies.add(zone.sensor)
    }
    for (const gate of this.chromaGates) {
      bodies.add(gate.sensor)
    }

    return [...bodies]
  }

  protected applyDefaultAdventureCollisionGroups(): void {
    for (const body of this.collectTrackBodies()) {
      const colliderCount = body.numColliders()
      for (let i = 0; i < colliderCount; i++) {
        const collider = body.collider(i)
        const groups = collider.collisionGroups()
        if (groups === RAPIER_DEFAULT_COLLISION_GROUPS || groups === -1) {
          collider.setCollisionGroups(COLLISION_GROUP_PRESETS.ADVENTURE)
        }
      }
    }
  }

  /**
   * Get sensor body for goal detection
   */
  getSensor(): PhysicsBody | null {
    return this.adventureSensor
  }

  /**
   * Get reset sensors for penalty zones
   */
  getResetSensors(): PhysicsBody[] {
    return this.resetSensors
  }

  /**
   * Check if adventure mode is currently active
   */
  isActive(): boolean {
    return this.adventureActive
  }

  /**
   * Get the current start position
   */
  getStartPos(): Vector3 {
    return this.currentStartPos
  }

  // --- Shared Helper for Materials ---
  // Construction lives in track-materials.ts; these keep the protected surface.

  protected getTrackMaterial(colorHex: string): StandardMaterial {
    return createTrackMaterial(this.scene, this.materials, colorHex)
  }

  /**
   * Get a PBR track material with emissive glow and clear coat.
   * Use this for tracks that should look more physically realistic.
   */
  protected getTrackPBRMaterial(colorHex: string): PBRMaterial {
    return createTrackPBRMaterial(this.scene, this.materials, colorHex)
  }

  /**
   * Resolve adventure track geometry material from the active track's premium profile.
   */
  protected getThemedTrackMaterial(role: TrackMaterialRole): StandardMaterial | PBRMaterial {
    return createThemedTrackMaterial(
      this.scene,
      this.materials,
      role,
      this.currentTrackInfo?.id ?? ''
    )
  }

  /** Materials created for the active adventure track (for live theme retinting). */
  getTrackMaterials(): (StandardMaterial | PBRMaterial)[] {
    return this.materials
  }

  /**
   * Build track geometry from a validated declarative definition (#296).
   */
  buildFromDefinition(def: TrackDefinition): TrackCursor {
    this.applyTrackGravity(def.gravityMultiplier ?? 1)

    return compileTrackDefinition(def, this.trackBuilderApi())
  }

  /**
   * The typed surface track modules build through (TS builders and the JSON
   * compiler alike). Rebuilt per build — clearTrack() swaps the lists out, so
   * a cached object would hold the old track's arrays.
   */
  protected trackBuilderApi(): TrackBuilderApi {
    const ctx = this.primitiveContext()
    return {
      scene: this.scene,
      hasWorld: Boolean(this.world),
      currentStartPos: this.currentStartPos,
      currentTrackInfo: this.currentTrackInfo,
      adventureTrack: this.adventureTrack,
      adventureBodies: this.adventureBodies,
      kinematicBindings: this.kinematicBindings,
      animatedObstacles: this.animatedObstacles,
      conveyorZones: this.conveyorZones,
      gravityWells: this.gravityWells,
      dampingZones: this.dampingZones,
      chromaGates: this.chromaGates,
      resetSensors: this.resetSensors,
      getTrackMaterial: (hex) => this.getTrackMaterial(hex),
      getTrackPBRMaterial: (hex) => this.getTrackPBRMaterial(hex),
      getThemedTrackMaterial: (role) => this.getThemedTrackMaterial(role),
      addStraightRamp: (...args) => primitives.addStraightRamp(ctx, ...args),
      addCurvedRamp: (...args) => primitives.addCurvedRamp(ctx, ...args),
      createBasin: (pos, material) => primitives.createBasin(ctx, pos, material),
      addExitPortal: (position, rotation, isActiveInitially) =>
        this.addExitPortal(position, rotation, isActiveInitially),
      createRotatingPlatform: (...args) => primitives.createRotatingPlatform(ctx, ...args),
      createChromaGate: (pos, color) => primitives.createChromaGate(ctx, pos, color),
      createArcPylon: (pos, mat) => primitives.createArcPylon(ctx, pos, mat),
      createStaticCylinder: (...args) => primitives.createStaticCylinder(ctx, ...args),
      createPinField: (...args) => primitives.createPinField(ctx, ...args),
      createInclinedMill: (...args) => primitives.createInclinedMill(ctx, ...args),
      createResetBasin: (pos, material) => primitives.createResetBasin(ctx, pos, material),
      createPinLattice: (spec, material) => primitives.createPinLattice(ctx, spec, material),
      createForceField: (...args) => primitives.createForceField(ctx, ...args),
      createStaticCone: (...args) => wells.createStaticCone(ctx, ...args),
      createAxisPullWell: (...args) => wells.createAxisPullWell(ctx, ...args),
      emitCollider: (desc) => this.emitCollider(desc),
      attachCollider: (parent, desc) => this.attachCollider(parent, desc),
    }
  }

  /** Swap the table's incline for the adventure baseline, scaled by the track's multiplier. */
  protected applyTrackGravity(multiplier: number): void {
    if (!this.world) return
    if (!this.storedGravity) {
      const g = this.world.gravity
      this.storedGravity = { x: g.x, y: g.y, z: g.z }
    }
    this.world.gravity = {
      x: ADVENTURE_GRAVITY.x * multiplier,
      y: ADVENTURE_GRAVITY.y * multiplier,
      z: ADVENTURE_GRAVITY.z * multiplier,
    }
  }

  /** Restore the table's gravity (called from clearTrack). */
  protected restoreTrackGravity(): void {
    if (!this.world || !this.storedGravity) return
    this.world.gravity = {
      x: this.storedGravity.x,
      y: this.storedGravity.y,
      z: this.storedGravity.z,
    }
    this.storedGravity = null
  }

  // --- Primitive Builders ---
  //
  // Geometry + mesh construction lives in track-primitives.ts (over the pure
  // layout maths in track-geometry.ts). Track modules reach it through
  // trackBuilderApi(); there are no per-primitive wrappers here.

  /** Context handed to each primitive. Rebuilt per call — clearTrack() swaps
   * the arrays out, so a cached context would hold the old track's lists. */
  private primitiveContext(): TrackPrimitiveContext {
    return {
      scene: this.scene,
      hasWorld: Boolean(this.world),
      adventureTrack: this.adventureTrack,
      adventureBodies: this.adventureBodies,
      kinematicBindings: this.kinematicBindings,
      gravityWells: this.gravityWells,
      chromaGates: this.chromaGates,
      resetSensors: this.resetSensors,
      materials: this.materials,
      emit: (desc) => this.colliders.emit(desc),
      emitField: (desc) => this.colliders.emitField(desc),
      attach: (parent, desc) => this.colliders.attach(parent, desc),
      getTrackMaterial: (hex) => this.getTrackMaterial(hex),
      setGoalSensor: (body) => {
        this.adventureSensor = body
      },
    }
  }

  /**
   * Declare the canonical exit portal position for this track.
   *
   * Call this from within a track builder function to record where the exit
   * portal should appear when the campaign supervisor activates it (on goal
   * completion or timer expiry). The position is consumed by
   * AdventureMode.activateExitPortal(), which falls back to a generic formula
   * when no position has been registered.
   *
   * @param position        World-space position of the portal centre.
   * @param _rotation       Optional orientation (reserved, not yet used).
   * @param _isActiveInitially  Reserved for future dormant portal visuals.
   */
  protected addExitPortal(
    position: Vector3,
    _rotation?: Quaternion,
    _isActiveInitially = false
  ): void {
    this.portalPosition = position.clone()
  }

  /**
   * Sets ball color state for collision filtering.
   */
  protected setBallColorState(ball: PhysicsBody, color: 'RED' | 'GREEN' | 'BLUE'): void {
    const collider = ball.collider(0)
    if (!collider) return

    let groups = 0

    switch (color) {
      case 'RED':
        groups = (GROUP_UNIVERSAL << 16) | MASK_RED
        break
      case 'GREEN':
        groups = (GROUP_UNIVERSAL << 16) | MASK_GREEN
        break
      case 'BLUE':
        groups = (GROUP_UNIVERSAL << 16) | MASK_BLUE
        break
    }

    collider.setCollisionGroups(groups)

    if (this.currentBallMesh) {
      const mat = this.currentBallMesh.material as StandardMaterial | PBRMaterial
      if (mat) {
        const matColor = color === 'RED' ? Color3.Red() : color === 'GREEN' ? Color3.Green() : Color3.Blue()
        mat.emissiveColor = matColor
        if ('diffuseColor' in mat) {
          mat.diffuseColor = matColor
        } else if ('albedoColor' in mat) {
          mat.albedoColor = matColor
        }
      }
    }
  }

  protected createExitPortal(
    position: Vector3,
    ringColorHex: string,
    coreColorHex: string,
    radius: number = 2.1,
    depth: number = 0.8
  ): primitives.ExitPortalParts {
    return primitives.createExitPortal(
      this.primitiveContext(), position, ringColorHex, coreColorHex, radius, depth
    )
  }
}
