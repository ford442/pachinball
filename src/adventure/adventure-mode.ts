/**
 * Adventure Mode Orchestrator
 *
 * Main controller for adventure mode that handles track selection, camera management,
 * physics updates, and event dispatching.
 */

import { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera'
import { Camera } from '@babylonjs/core/Cameras/camera'
import { Vector3, Quaternion } from '@babylonjs/core/Maths/math.vector'
import { Mesh } from '@babylonjs/core/Meshes/mesh'
import type { PhysicsBody } from '../core/physics-api'
import { COLLISION_GROUP_PRESETS } from '../game-elements/physics'
import { TALL_ASPECT } from '../game-elements/camera-controller'
import { AdventurePortalMixin } from './adventure-portal'
import { cameraPresetFor } from './camera-presets'
import { AdventureTrackType } from './adventure-types'
import { getTrackStartAnchor } from './portal-routing'
import { getTrackManifest } from './manifests'
import { TRACK_CATALOG } from './adventure-track-progression'
import {
  createEmptyTeardownStats,
  type TrackResourceCounts,
  type TrackTeardownStats,
} from './track-teardown-stats'
import { FALLOUT_Y_THRESHOLD } from './adventure-portal-types'

import { loadDataTrackDefinition } from './track-data-registry'
import type { StaticSceneGate } from '../core/static-scene-gate'
import type { TrackDefinition } from '../schemas/track'

export { AdventureTrackType }

export class AdventureMode extends AdventurePortalMixin {
  /** Current zone/track type for zone transition detection */
  private currentZone: AdventureTrackType | null = null
  /** `GamePhysicsController.requestPoseSnap`, or null headless / in tests. */
  private requestPoseSnap: ((body: PhysicsBody) => void) | null = null
  /** Previous zone for transition intensity calculation */
  private previousZone: AdventureTrackType | null = null

  /** Soft-fail message from the last rejected data-track load (HUD). */
  private lastTrackLoadError: string | null = null

  /** The definition the current track was built from (null before the first build). */
  private currentTrackDefinition: TrackDefinition | null = null

  private activeBallBodies: PhysicsBody[] = []
  private lastTeardownStats: TrackTeardownStats | null = null
  private staticSceneGate: Pick<StaticSceneGate, 'hold' | 'invalidate'> | null = null

  /** A track build or clear rewrites the mesh set and the shadow casters; the gate thaws for it. */
  setStaticSceneGate(gate: Pick<StaticSceneGate, 'hold' | 'invalidate'> | null): void {
    this.staticSceneGate = gate
  }

  getLastTeardownStats(): TrackTeardownStats | null {
    return this.lastTeardownStats
  }

  /** Soft-fail reason from the last rejected declarative track load. */
  getLastTrackLoadError(): string | null {
    return this.lastTrackLoadError
  }

  getTrackResourceCounts(): TrackResourceCounts {
    let colliders = 0
    for (const body of this.adventureBodies) {
      colliders += body.numColliders()
    }
    for (const zone of this.conveyorZones) {
      colliders += zone.sensor.numColliders()
    }
    for (const well of this.gravityWells) {
      colliders += well.sensor.numColliders()
    }
    for (const zone of this.dampingZones) {
      colliders += zone.sensor.numColliders()
    }
    for (const gate of this.chromaGates) {
      colliders += gate.sensor.numColliders()
    }
    if (this.adventureSensor) {
      colliders += this.adventureSensor.numColliders()
    }
    for (const sensor of this.resetSensors) {
      colliders += sensor.numColliders()
    }
    if (this.exitPortal) {
      colliders += this.exitPortal.sensor.numColliders()
    }

    return {
      meshes: this.adventureTrack.length,
      materials: this.materials.length,
      bodies:
        this.adventureBodies.length +
        this.conveyorZones.length +
        this.gravityWells.length +
        this.dampingZones.length +
        this.chromaGates.length +
        this.resetSensors.length +
        (this.adventureSensor ? 1 : 0) +
        (this.exitPortal ? 1 : 0),
      colliders,
    }
  }

  /**
   * Get current zone/track type
   */
  getCurrentZone(): AdventureTrackType | null {
    return this.currentZone
  }

  /**
   * Get previous zone (for transition effects)
   */
  getPreviousZone(): AdventureTrackType | null {
    return this.previousZone
  }

  /**
   * Update physics and animation state
   */
  update(dt: number = 0.016, ballBodies: PhysicsBody[] = []): void {
    if (!this.adventureActive) return

    this.timeAccumulator += dt
    this.activeBallBodies = ballBodies
    this.updateExitPortal(dt)
    this.recoverFallenBalls(ballBodies)

    // Camera update
    if (this.followCamera && ballBodies.length > 0 && this.currentCameraPreset) {
      this.updateCinematicCamera(ballBodies[0]!, dt)
    }

    // Animate Obstacles
    for (const obst of this.animatedObstacles) {
      if (obst.type === 'PISTON') {
        const yOffset = Math.sin(this.timeAccumulator * obst.frequency + obst.phase) * obst.amplitude
        const newY = obst.basePos.y + yOffset
        obst.body.setNextKinematicTranslation({ x: obst.basePos.x, y: newY, z: obst.basePos.z })
      } else if (obst.type === 'OSCILLATOR') {
        const offset = Math.sin(this.timeAccumulator * obst.frequency + obst.phase) * obst.amplitude
        const axis = obst.axis || new Vector3(0, 1, 0)
        const move = axis.scale(offset)
        const newPos = obst.basePos.add(move)
        obst.body.setNextKinematicTranslation({ x: newPos.x, y: newPos.y, z: newPos.z })
      } else if (obst.type === 'ROTATING_OSCILLATOR') {
        const angle = Math.sin(this.timeAccumulator * obst.frequency + obst.phase) * obst.amplitude
        const axis = obst.axis || new Vector3(0, 1, 0)
        const baseRot = obst.baseRot || new Quaternion()
        const offsetRot = Quaternion.RotationAxis(axis, angle)
        const newRot = baseRot.multiply(offsetRot)
        obst.body.setNextKinematicRotation({ x: newRot.x, y: newRot.y, z: newRot.z, w: newRot.w })
      }
    }

    // Apply Conveyor Forces
    for (const zone of this.conveyorZones) {
      for (const ball of ballBodies) {
        if (this.testSensorOverlap(zone.sensor, ball)) {
          const imp = zone.force.scale(dt)
          this.applyBallImpulse(ball, imp.x, imp.y, imp.z)
        }
      }
    }

    // Apply Gravity Wells
    for (const well of this.gravityWells) {
      for (const ball of ballBodies) {
        if (this.testSensorOverlap(well.sensor, ball)) {
          const ballPos = ball.translation()
          const dir = well.center.subtract(new Vector3(ballPos.x, ballPos.y, ballPos.z)).normalize()
          const imp = dir.scale(well.strength * dt)
          this.applyBallImpulse(ball, imp.x, imp.y, imp.z)
        }
      }
    }

    // Apply Damping Zones
    for (const zone of this.dampingZones) {
      for (const ball of ballBodies) {
        if (this.testSensorOverlap(zone.sensor, ball)) {
          const vel = ball.linvel()
          this.applyBallImpulse(
            ball,
            -vel.x * zone.damping * dt,
            -vel.y * zone.damping * dt,
            -vel.z * zone.damping * dt
          )
        }
      }
    }

    // Apply Chroma Gates
    for (const gate of this.chromaGates) {
      for (const ball of ballBodies) {
        if (this.testSensorOverlap(gate.sensor, ball)) {
          this.setBallColorState(ball, gate.colorType)
        }
      }
    }

    // Sync kinematic bodies to visuals
    const allBindings = [...this.kinematicBindings, ...this.animatedObstacles]
    for (const binding of allBindings) {
      if (!binding.body || !binding.mesh) continue
      const pos = binding.body.translation()
      const rot = binding.body.rotation()
      binding.mesh.position.set(pos.x, pos.y, pos.z)
      if (!binding.mesh.rotationQuaternion) {
        binding.mesh.rotationQuaternion = new Quaternion(rot.x, rot.y, rot.z, rot.w)
      } else {
        binding.mesh.rotationQuaternion.set(rot.x, rot.y, rot.z, rot.w)
      }
    }
  }

  /**
   * Activates Adventure Mode
   */
  async start(
    ballBody: PhysicsBody,
    currentCamera: Camera,
    ballMesh: Mesh | undefined,
    trackType: AdventureTrackType = AdventureTrackType.CYBER_CORE
  ): Promise<void> {
    if (this.adventureActive) return
    this.adventureActive = true

    // Track zone transition
    this.previousZone = this.currentZone
    this.currentZone = trackType

    // Reset camera transition timer for cinematic entry
    this.cameraTransitionTime = 0

    // Notify the Game class to update the Display
    if (this.onEvent) this.onEvent('START', trackType)

    // Emit zone enter event for initial zone
    if (this.onEvent) this.onEvent('ZONE_ENTER', {
      zone: trackType,
      previousZone: this.previousZone,
      isMajor: true
    })

    // Build the selected track
    await this.buildTrack(trackType)

    // Reset ball velocity
    ballBody.setLinvel({ x: 0, y: 0, z: 0 }, true)
    ballBody.setAngvel({ x: 0, y: 0, z: 0 }, true)
    ballBody.setTranslation({ x: this.currentStartPos.x, y: this.currentStartPos.y, z: this.currentStartPos.z }, true)
    this.requestPoseSnap?.(ballBody)

    // Store original camera to restore later
    this.tableCamera = currentCamera
    this.currentBallMesh = ballMesh || null
    this.activeBallBodies = [ballBody]

    // Load track-specific camera preset. JSON schema override wins, then the
    // manifest's cameraPresetId, then the track id itself, then DEFAULT.
    const dataDef = this.currentTrackDefinition
    const presetKey =
      dataDef?.cameraPresetId ??
      getTrackManifest(trackType)?.cameraPresetId ??
      trackType
    this.currentCameraPreset = cameraPresetFor(presetKey)
    const preset = this.currentCameraPreset

    // Create new RPG-style Isometric Camera with preset configuration
    this.followCamera = new ArcRotateCamera(
      'adventureCam',
      preset.alpha,
      preset.beta,
      preset.radius,
      Vector3.Zero(),
      this.scene
    )

    // Apply preset camera settings
    this.followCamera.fov = preset.fov
    this.followCamera.lowerRadiusLimit = preset.minRadius
    this.followCamera.upperRadiusLimit = preset.maxRadius
    this.followCamera.lowerBetaLimit = preset.minBeta
    this.followCamera.upperBetaLimit = preset.maxBeta

    const canvas = this.scene.getEngine().getRenderingCanvas()
    // The presets are framed for the cabinet box. A portrait phone's canvas is far taller, so hold
    // the width there instead of the height (#672).
    if (canvas && canvas.clientWidth < canvas.clientHeight * TALL_ASPECT) {
      this.followCamera.fovMode = Camera.FOVMODE_HORIZONTAL_FIXED
    }
    this.followCamera.attachControl(canvas, true)

    if (ballMesh) {
      this.followCamera.lockedTarget = ballMesh
    }

    this.scene.activeCamera = this.followCamera
    this.scene.activeCameras = [this.followCamera]
  }

  /**
   * Build the specified track. The gate stays thawed across the whole (possibly async) build.
   */
  private async buildTrack(trackType: AdventureTrackType): Promise<void> {
    const release = this.staticSceneGate?.hold('track:build', { shadows: true })
    try {
      await this.buildTrackUnguarded(trackType)
    } finally {
      release?.()
    }
  }

  private async buildTrackUnguarded(trackType: AdventureTrackType): Promise<void> {
    // Reset per-track state so each builder starts fresh
    this.portalPosition = null
    this.currentTrackDefinition = null
    this.currentTrackInfo = TRACK_CATALOG[trackType] ?? null
    this.currentStartPos = getTrackStartAnchor(trackType)

    const manifest = getTrackManifest(trackType)

    if (!manifest) {
      // No manifest survived registry validation for this id. Report it rather
      // than silently leaving an empty world the player can fall through.
      this.lastTrackLoadError = `No registered track manifest for ${trackType}`
      console.error(`[AdventureMode] ${this.lastTrackLoadError}`)
      return
    }

    // The track JSON (and the schema that parses it) are lazy chunks, fetched on first build.
    const loaded = await loadDataTrackDefinition(trackType)
    // end() may have landed while the chunk was in flight.
    if (!this.adventureActive) return
    if (!loaded.ok) {
      this.lastTrackLoadError = `Track ${trackType} (${manifest.dataPath}): ${loaded.error}`
      console.error(`[AdventureMode] ${this.lastTrackLoadError}`)
      return
    }
    this.currentTrackDefinition = loaded.definition
    this.buildFromDefinition(loaded.definition)
    this.applyDefaultAdventureCollisionGroups()
  }

  /**
   * Switch to a new zone in Dynamic Adventure Mode
   */
  switchZone(newZone: AdventureTrackType, ballPosition?: Vector3): boolean {
    if (!this.adventureActive) {
      console.warn('[AdventureMode] Cannot switch zone: adventure not active')
      return false
    }

    if (this.currentZone === newZone) {
      return false
    }

    this.deactivateExitPortal()

    this.previousZone = this.currentZone
    this.currentZone = newZone

    // Reset camera transition timer for smooth zone switch
    this.cameraTransitionTime = 0

    this.currentCameraPreset = cameraPresetFor(newZone)
    if (this.currentCameraPreset) {
      this.applyCameraPresetTransition(this.currentCameraPreset, 0.7)
    }

    if (this.onEvent) {
      this.onEvent('ZONE_ENTER', {
        zone: newZone,
        previousZone: this.previousZone,
        isMajor: this.isMajorZoneTransition(this.previousZone, newZone),
        ballPosition: ballPosition,
      })
    }

    console.log(`[AdventureMode] Zone switched: ${this.previousZone} -> ${newZone}`)
    return true
  }

  /**
   * Determine if a zone transition is "major" (triggers stronger effects)
   */
  private isMajorZoneTransition(from: AdventureTrackType | null, to: AdventureTrackType): boolean {
    if (!from) return true

    const dangerZones = [
      AdventureTrackType.SINGULARITY_WELL,
      AdventureTrackType.FIREWALL_BREACH,
      AdventureTrackType.GLITCH_SPIRE,
      AdventureTrackType.SOLAR_FLARE,
    ]

    const calmZones = [
      AdventureTrackType.DIGITAL_ZEN_GARDEN,
      AdventureTrackType.SYNTHWAVE_SURF,
      AdventureTrackType.RETRO_WAVE_HILLS,
    ]

    const techZones = [
      AdventureTrackType.CYBER_CORE,
      AdventureTrackType.CPU_CORE,
      AdventureTrackType.NEURAL_NETWORK,
      AdventureTrackType.MAGNETIC_STORAGE,
    ]

    const fromDanger = dangerZones.includes(from)
    const toDanger = dangerZones.includes(to)
    const fromCalm = calmZones.includes(from)
    const toCalm = calmZones.includes(to)
    const fromTech = techZones.includes(from)
    const toTech = techZones.includes(to)

    if (fromDanger !== toDanger) return true
    if (fromCalm !== toCalm) return true
    if (fromTech !== toTech) return true

    return false
  }

  /**
   * Switch to a new track while keeping adventure mode active.
   * Tears down the old track's geometry and physics, builds the new track,
   * and resets the camera transition for a cinematic entry.
   */
  async switchToTrack(newZone: AdventureTrackType): Promise<boolean> {
    if (!this.adventureActive) {
      console.warn('[AdventureMode] Cannot switch track: adventure not active')
      return false
    }

    // Load and parse the track before teardown so a bad JSON never clears a healthy world
    const loaded = await loadDataTrackDefinition(newZone)
    if (!this.adventureActive) return false
    if (!loaded.ok) {
      this.lastTrackLoadError = loaded.error
      console.warn(`[AdventureMode] ${this.lastTrackLoadError}`)
      return false
    }
    const dataDef = loaded.definition
    this.lastTrackLoadError = null

    this.deactivateExitPortal()

    const zoneChanged = this.currentZone !== newZone
    if (zoneChanged) {
      this.previousZone = this.currentZone
      this.currentZone = newZone
    }

    // Reset camera transition timer for cinematic entry
    this.cameraTransitionTime = 0

    const presetKey = dataDef.cameraPresetId ?? newZone
    this.currentCameraPreset = cameraPresetFor(presetKey)

    // Tear down old track geometry and physics
    this.clearTrack()

    // Build new track
    await this.buildTrack(newZone)
    this.teleportActiveBallsToStart()

    // Update follow-camera preset without recreating the camera
    if (this.followCamera && this.currentCameraPreset) {
      this.applyCameraPresetTransition(this.currentCameraPreset, 0.7)
    }

    if (zoneChanged && this.onEvent) {
      this.onEvent('ZONE_ENTER', {
        zone: newZone,
        previousZone: this.previousZone,
        isMajor: this.isMajorZoneTransition(this.previousZone, newZone),
      })
    }

    console.log(`[AdventureMode] Track switched: ${this.previousZone} -> ${newZone}`)
    return true
  }

  /**
   * End adventure mode and cleanup
   */
  end(): void {
    if (!this.adventureActive) return
    this.adventureActive = false
    this.deactivateExitPortal()

    if (this.onEvent) this.onEvent('END')
    this.currentZone = null
    this.previousZone = null

    // Restore Table Camera
    if (this.tableCamera) {
      this.scene.activeCamera = this.tableCamera
      this.scene.activeCameras = [this.tableCamera]
      this.followCamera?.dispose()
      this.followCamera = null
    }

    this.currentBallMesh = null
    this.currentCameraPreset = null
    this.resetBallCollisionGroups()
    this.activeBallBodies = []

    this.clearTrack()
  }

  respawnBallAtStart(ballBody: PhysicsBody, index = 0): void {
    const lateralOffset = index * 0.35
    ballBody.setLinvel({ x: 0, y: 0, z: 0 }, true)
    ballBody.setAngvel({ x: 0, y: 0, z: 0 }, true)
    ballBody.setTranslation({
      x: this.currentStartPos.x + lateralOffset,
      y: this.currentStartPos.y,
      z: this.currentStartPos.z,
    }, true)
    this.requestPoseSnap?.(ballBody)
  }

  /** Presentation hook: a teleported ball's mesh is drawn at its new pose, not blended to it (#523). */
  setPoseSnapRequester(fn: ((body: PhysicsBody) => void) | null): void {
    this.requestPoseSnap = fn
  }

  private recoverFallenBalls(ballBodies: PhysicsBody[]): void {
    for (const [index, ballBody] of ballBodies.entries()) {
      const pos = ballBody.translation()
      if (pos.y < FALLOUT_Y_THRESHOLD) {
        this.respawnBallAtStart(ballBody, index)
      }
    }
  }

  private teleportActiveBallsToStart(): void {
    for (const [index, ballBody] of this.activeBallBodies.entries()) {
      this.respawnBallAtStart(ballBody, index)
    }
  }

  private resetBallCollisionGroups(): void {
    for (const ballBody of this.activeBallBodies) {
      const colliderCount = ballBody.numColliders()
      for (let i = 0; i < colliderCount; i++) {
        ballBody.collider(i).setCollisionGroups(COLLISION_GROUP_PRESETS.BALL)
      }
    }
  }

  /**
   * Dispose all track-specific geometry and physics bodies.
   * Called by both switchToTrack() and end().
   */
  private clearTrack(): void {
    this.staticSceneGate?.invalidate('track:clear', { shadows: true })
    const stats = createEmptyTeardownStats()
    stats.meshesDisposed = this.adventureTrack.length
    stats.materialsDisposed = this.materials.length
    stats.bodiesRemoved = this.adventureBodies.length
    stats.conveyorZonesRemoved = this.conveyorZones.length
    stats.gravityWellsRemoved = this.gravityWells.length
    stats.dampingZonesRemoved = this.dampingZones.length
    stats.resetSensorsRemoved = this.resetSensors.length
    stats.chromaGatesRemoved = this.chromaGates.length
    stats.adventureSensorRemoved = this.adventureSensor ? 1 : 0
    stats.exitPortalsRemoved = this.portalsRemovedSinceClear
    this.portalsRemovedSinceClear = 0

    this.timeAccumulator = 0
    this.portalPosition = null
    this.currentTrackInfo = null
    this.restoreTrackGravity()
    this.resetTrackColliders()

    // Cleanup Visuals — dispose materials/textures to avoid GPU leaks across long sessions
    for (const mesh of this.adventureTrack) {
      mesh.dispose(false, true)
    }
    this.adventureTrack = []
    for (const mat of this.materials) {
      mat.dispose()
    }
    this.materials = []
    this.kinematicBindings = []
    this.animatedObstacles = []

    // Cleanup Physics — remove every adventure-owned body from the Rapier world
    for (const body of this.adventureBodies) {
      if (this.world.getRigidBody(body.handle)) {
        this.world.removeRigidBody(body)
      } else {
        stats.lingeringBodies++
      }
    }
    this.adventureBodies = []

    for (const zone of this.conveyorZones) {
      if (this.world.getRigidBody(zone.sensor.handle)) {
        this.world.removeRigidBody(zone.sensor)
      } else {
        stats.lingeringBodies++
      }
    }
    this.conveyorZones = []

    for (const well of this.gravityWells) {
      if (this.world.getRigidBody(well.sensor.handle)) {
        this.world.removeRigidBody(well.sensor)
      } else {
        stats.lingeringBodies++
      }
    }
    this.gravityWells = []

    for (const zone of this.dampingZones) {
      if (this.world.getRigidBody(zone.sensor.handle)) {
        this.world.removeRigidBody(zone.sensor)
      } else {
        stats.lingeringBodies++
      }
    }
    this.dampingZones = []

    if (this.adventureSensor) {
      if (this.world.getRigidBody(this.adventureSensor.handle)) {
        this.world.removeRigidBody(this.adventureSensor)
      } else {
        stats.lingeringBodies++
      }
      this.adventureSensor = null
    }

    for (const sensor of this.resetSensors) {
      if (this.world.getRigidBody(sensor.handle)) {
        this.world.removeRigidBody(sensor)
      } else {
        stats.lingeringBodies++
      }
    }
    this.resetSensors = []

    for (const gate of this.chromaGates) {
      if (this.world.getRigidBody(gate.sensor.handle)) {
        this.world.removeRigidBody(gate.sensor)
      } else {
        stats.lingeringBodies++
      }
    }
    this.chromaGates = []

    this.lastTeardownStats = stats
    if (stats.lingeringBodies > 0) {
      console.warn('[AdventureMode] Track teardown left lingering bodies:', stats)
    }
  }
}
