import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial'
import { createStandardMaterial } from '../materials/material-basic'
import type { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial'
import { Color3 } from '@babylonjs/core/Maths/math.color'
import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import { Mesh } from '@babylonjs/core/Meshes/mesh'
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder'
import { Scene } from '@babylonjs/core/scene'
import type { PhysicsApi, PhysicsBody, PhysicsWorldSink } from '../core/physics-api'
import { smoothingFactor } from '../core/smoothing'
import { getMaterialLibrary } from '../materials'
import type { PhysicsBinding, BumperVisual, BumperView } from '../game-elements/types'
import { INTENSITY, STATE_PROFILES, PALETTE, color, emissive, stateEmissive } from '../game-elements/visual-language'
import { authorBumper, BUMPER_HOLOGRAM_Y, VANILLA_BUMPERS } from '../table/table-colliders'

/** The outer shell's footprint (cylinder radius plus the ball's) and top, for the see-through test. */
const SHELL_RADIUS = 0.9
const SHELL_HEIGHT = 4.0
const SHELL_CENTER_Y = 2.0
/** Share of the shell (and pillar) left when a ball is behind it. */
const SHELL_SEE_THROUGH = 0.2

/** How fast a bumper eases toward its state colour, its hologram's, and a see-through shell's visibility (1/s). */
const BODY_RATE = 5
const HOLOGRAM_RATE = 8
const SHELL_RATE = 10

/**
 * Does the sight line from `eye` to `ball` pass through the upright cylinder at (x, z)? The part of
 * the segment inside the cylinder's footprint must also come down below its top.
 */
export function shellHidesBall(
  eye: { x: number; y: number; z: number },
  ball: { x: number; y: number; z: number },
  x: number,
  z: number,
  radius: number = SHELL_RADIUS,
  height: number = SHELL_HEIGHT,
): boolean {
  const dx = ball.x - eye.x
  const dz = ball.z - eye.z
  const ox = eye.x - x
  const oz = eye.z - z
  const a = dx * dx + dz * dz
  let from = 0
  let to = 1
  if (a > 1e-9) {
    // |o + t·d|² = r², for the t range inside the footprint.
    const b = 2 * (ox * dx + oz * dz)
    const disc = b * b - 4 * a * (ox * ox + oz * oz - radius * radius)
    if (disc <= 0) return false
    const root = Math.sqrt(disc)
    from = Math.max(0, (-b - root) / (2 * a))
    to = Math.min(1, (-b + root) / (2 * a))
    if (from > to) return false
  } else if (ox * ox + oz * oz > radius * radius) {
    return false
  }
  const dy = ball.y - eye.y
  return Math.min(eye.y + dy * from, eye.y + dy * to) <= height
}

export class BumperBuilder {
  private scene: Scene
  private world: PhysicsWorldSink
  private rapier: PhysicsApi
  private matLib: ReturnType<typeof getMaterialLibrary>
  private meshes: Mesh[] = []
  private bodies: PhysicsBody[] = []

  constructor(
    scene: Scene,
    world: PhysicsWorldSink,
    rapier: PhysicsApi,
  ) {
    this.scene = scene
    this.world = world
    this.rapier = rapier
    this.matLib = getMaterialLibrary(scene)
  }

  createBumpers(specs?: { x: number; z: number; color: string; scale: number }[]): {
    bumpers: Map<string, Mesh>
    bindings: PhysicsBinding[]
    bumperBodies: PhysicsBody[]
    bumperVisuals: BumperVisual[]
    meshes: Mesh[]
  } {
    const bumpers = new Map<string, Mesh>()
    const bindings: PhysicsBinding[] = []
    const bumperBodies: PhysicsBody[] = []
    const bumperVisuals: BumperVisual[] = []
    const meshes: Mesh[] = []

    const make = (x: number, z: number, colorHex: string, scale: number = 1.0) => {
      // ================================================================
      // ORGANIC BUMPER BODY - Flattened sphere with LOD
      // ================================================================
      const bumperHigh = MeshBuilder.CreateSphere('bump_high', { diameter: 0.9 * scale, segments: 32 }, this.scene)
      bumperHigh.position.set(x, 0.5, z)
      bumperHigh.scaling = new Vector3(1, 0.7, 1)

      const bumperMedium = MeshBuilder.CreateSphere('bump_med', { diameter: 0.9 * scale, segments: 16 }, this.scene)
      bumperMedium.scaling = new Vector3(1, 0.7, 1)

      const bumperLow = MeshBuilder.CreateSphere('bump_low', { diameter: 0.9 * scale, segments: 8 }, this.scene)
      bumperLow.scaling = new Vector3(1, 0.7, 1)

      bumperHigh.addLODLevel(15, bumperMedium)
      bumperHigh.addLODLevel(30, bumperLow)
      bumperHigh.addLODLevel(50, null)

      const bumper = bumperHigh

      // Use enhanced bumper materials with map-reactive glow
      const bodyMat = this.matLib.getEnhancedBumperBodyMaterial(colorHex)
      bumper.material = bodyMat

      // ================================================================
      // BUMPER CAP - Subtle beveled top
      // ================================================================
      const bumperCap = MeshBuilder.CreateSphere('bump_cap', { diameter: 0.55 * scale, segments: 16 }, this.scene)
      bumperCap.position.set(x, 0.5 + 0.22 * scale, z)
      bumperCap.scaling = new Vector3(1, 0.35, 1)
      bumperCap.material = bodyMat

      // ================================================================
      // DEEP EMISSIVE RING - Torus around equator
      // ================================================================
      const bumperRing = MeshBuilder.CreateTorus('bump_ring', {
        diameter: 0.78 * scale,
        thickness: 0.055 * scale,
        tessellation: 48
      }, this.scene)
      bumperRing.position.set(x, 0.38 * scale, z)
      bumperRing.rotation.x = Math.PI / 2

      // Use enhanced ring material with deeper emissive
      const ringMat = this.matLib.getEnhancedBumperRingMaterial(colorHex)
      bumperRing.material = ringMat

      // --- REFINED HOLOGRAM PILLAR (tapered for organic look) ---
      const holoInner = MeshBuilder.CreateCylinder('holoInner', { diameterTop: 0.35, diameterBottom: 0.65, height: 2.5, tessellation: 24 }, this.scene)
      holoInner.position.set(x, BUMPER_HOLOGRAM_Y, z)

      const innerMat = this.matLib.getHologramMaterial(colorHex, true)
      holoInner.material = innerMat

      const holoOuter = MeshBuilder.CreateCylinder('holoOuter', { diameterTop: 0.9, diameterBottom: 1.4, height: SHELL_HEIGHT, tessellation: 24 }, this.scene)
      holoOuter.material = this.matLib.getBumperShellMaterial(colorHex)
      holoOuter.parent = holoInner
      // Local to the pillar: setting `parent` does not rebase a position.
      holoOuter.position.set(0, SHELL_CENTER_Y - BUMPER_HOLOGRAM_Y, 0)

      // Thin wireframe hologram ring floating above bumper
      const wireframeRing = MeshBuilder.CreateTorus('bump_wireframe', {
        diameter: 0.6 * scale,
        thickness: 0.008 * scale,
        tessellation: 32
      }, this.scene)
      wireframeRing.position.set(x, 0.9 * scale, z)
      wireframeRing.rotation.x = Math.PI / 2

      const wfMat = createStandardMaterial(this.scene, 'bumpWireframeMat')
      wfMat.emissiveColor = Color3.FromHexString(colorHex)
      wfMat.disableLighting = true
      wfMat.wireframe = true
      wireframeRing.material = wfMat

      const body = authorBumper(this.world, this.rapier, x, z, scale)

      bindings.push({ mesh: bumper, rigidBody: body })
      bumperBodies.push(body)
      this.bodies.push(body)
      const initialEmissive = emissive(colorHex, INTENSITY.ACTIVE)

      bumperVisuals.push({
        mesh: bumper,
        body: body,
        hologram: holoInner,
        hologramAnchor: { x, y: BUMPER_HOLOGRAM_Y, z },
        hitTime: 0,
        sweep: Math.random(),
        targetEmissive: initialEmissive.clone(),
        currentEmissive: initialEmissive.clone(),
        flashTimer: 0,
        color: colorHex,
        ownColor: colorHex,
        wireframeRing: wireframeRing,
      })
      meshes.push(bumper, bumperCap, bumperRing, holoInner, holoOuter, wireframeRing)
      this.meshes.push(bumper, bumperCap, bumperRing, holoInner, holoOuter, wireframeRing)
    }

    // No specs: the vanilla layout (`VANILLA_BUMPERS`, all left of the launch corridor). An empty
    // list is a table with no bumpers, as the headless table reads it.
    for (const s of specs ?? VANILLA_BUMPERS) {
      make(s.x, s.z, s.color, s.scale)
    }

    return {
      bumpers,
      bindings,
      bumperBodies,
      bumperVisuals,
      meshes
    }
  }

  updateBumpers(dt: number, bumperVisuals: BumperVisual[], view?: BumperView): void {
    const time = performance.now() * 0.001
    // No white flashes in photosensitive or reduced-motion mode.
    const flash = view?.calm ? 0 : INTENSITY.ACTIVE
    const bodyEase = smoothingFactor(BODY_RATE, dt)
    const hologramEase = smoothingFactor(HOLOGRAM_RATE, dt)

    bumperVisuals.forEach((vis) => {
      const mat = vis.mesh.material as PBRMaterial

      // ---- Smooth emissive interpolation (lerp toward target) ----
      if (vis.currentEmissive && vis.targetEmissive) {
        Color3.LerpToRef(vis.currentEmissive, vis.targetEmissive, bodyEase, vis.currentEmissive)

        // State entry flash - brief white flash on state transition
        if (vis.flashTimer && vis.flashTimer > 0) {
          vis.flashTimer -= dt
          const flashIntensity = Math.max(0, vis.flashTimer / 0.1)
          const flashColor = vis.currentEmissive.add(color(PALETTE.WHITE).scale(flashIntensity * flash))
          mat.emissiveColor = flashColor
        } else {
          mat.emissiveColor = vis.currentEmissive
        }
      }

      // Rotate the inner hologram
      if (vis.hologram) {
        vis.hologram.rotation.y += dt * 1.5
        vis.hologram.position.y = 1.8 + Math.sin(time * 2 + vis.sweep * 10) * 0.1

        // Rotate child (Outer) in opposite direction if it exists
        const child = vis.hologram.getChildren()[0] as Mesh
        if (child) {
          child.rotation.y -= dt * 3.0
        }

        if (view && vis.hologramAnchor) this.thinShell(dt, vis, child, view)

        // Hologram state sync - sync hologram emissive with bumper target
        if (vis.targetEmissive && vis.hologram.material) {
          const holoMat = vis.hologram.material as PBRMaterial
          Color3.LerpToRef(
            holoMat.emissiveColor,
            vis.targetEmissive.scale(1.2),
            hologramEase,
            holoMat.emissiveColor
          )
        }
      }

      // Rotate wireframe ring slowly
      if (vis.wireframeRing) {
        vis.wireframeRing.rotation.z += dt * 0.8
      }

      if (vis.hitTime > 0) {
        vis.hitTime -= dt
        // Elastic bounce instead of linear
        const bouncePhase = Math.sin((1 - vis.hitTime / 0.2) * Math.PI)
        const s = 1 + bouncePhase * 0.4 // Peak at 1.4x scale
        vis.mesh.scaling.set(s, s, s)

        // Add slight squash in Y during peak stretch
        if (vis.hitTime > 0.1) {
          vis.mesh.scaling.y = 1 - bouncePhase * 0.2
        }

        // Hit energy pulse - brief white flash on impact
        if (vis.currentEmissive) {
          const flashIntensity = flash * Math.max(0, vis.hitTime / 0.2)
          mat.emissiveColor = vis.currentEmissive.add(color(PALETTE.WHITE).scale(flashIntensity))
        }

        if (vis.hologram) {
          // Hologram counter-pulse
          const holoS = 1 + (0.2 - vis.hitTime) * 2 // Inverse timing
          vis.hologram.scaling.set(1, 1 + holoS * 0.3, 1)
          vis.hologram.material!.alpha = 0.8 + bouncePhase * 0.2
        }
      } else {
        vis.mesh.scaling.set(1, 1, 1)
        if (vis.hologram) {
          vis.hologram.scaling.set(1, 1, 1)
          vis.hologram.material!.alpha = 0.5
        }
      }
    })
  }

  /** Fade a bumper's pillar and shell while any ball is behind them, and back again. */
  private thinShell(dt: number, vis: BumperVisual, shell: Mesh | undefined, view: BumperView): void {
    const { x, z } = vis.hologramAnchor!
    let target = 1
    for (const ball of view.balls) {
      if (shellHidesBall(view.eye, ball.translation(), x, z)) {
        target = SHELL_SEE_THROUGH
        break
      }
    }
    const pillar = vis.hologram!
    const visibility = pillar.visibility + (target - pillar.visibility) * smoothingFactor(SHELL_RATE, dt)
    pillar.visibility = visibility
    if (shell) shell.visibility = visibility
  }

  setBumperState(state: 'IDLE' | 'REACH' | 'FEVER' | 'JACKPOT' | 'ADVENTURE', bumperVisuals: BumperVisual[]): void {
    const stateColor = stateEmissive(state, INTENSITY.ACTIVE)
    const profile = STATE_PROFILES[state]

    bumperVisuals.forEach(vis => {
      // IDLE gives each bumper its own colour back.
      const targetColor = state === 'IDLE' && vis.ownColor ? emissive(vis.ownColor, INTENSITY.ACTIVE) : stateColor
      // Flash on entering a state only: the jackpot sequence re-applies its state every frame.
      if (!vis.targetEmissive?.equals(targetColor)) vis.flashTimer = 0.1
      vis.targetEmissive = targetColor.clone()

      // Apply state-specific surface properties
      const mat = vis.mesh.material as PBRMaterial
      if (profile) {
        mat.roughness = profile.roughness
        mat.metallic = profile.metallic
      }

      // Update wireframe ring color to match state
      if (vis.wireframeRing?.material) {
        (vis.wireframeRing.material as StandardMaterial).emissiveColor = targetColor
      }
    })
  }

  /**
   * Update bumper wireframe ring colors to match the current map theme.
   */
  updateBumperColors(mapColorHex: string, bumperVisuals: BumperVisual[]): void {
    const col = Color3.FromHexString(mapColorHex)
    bumperVisuals.forEach(vis => {
      if (vis.wireframeRing?.material) {
        (vis.wireframeRing.material as StandardMaterial).emissiveColor = col
      }
      vis.color = mapColorHex
    })
  }

  dispose(): void {
    for (const body of this.bodies) {
      if (this.world.getRigidBody(body.handle)) {
        this.world.removeRigidBody(body)
      }
    }
    this.bodies = []

    for (const mesh of this.meshes) {
      if (!mesh.isDisposed()) {
        mesh.dispose()
      }
    }
    this.meshes = []
  }
}
