// Main GameObjects orchestrator
import { createStandardMaterial } from '../materials/material-basic'
import { Color3 } from '@babylonjs/core/Maths/math.color'
import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh'
import { Mesh } from '@babylonjs/core/Meshes/mesh'
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder'
import { TransformNode } from '@babylonjs/core/Meshes/transformNode'
import { Scene } from '@babylonjs/core/scene'
import { getMaterialLibrary } from '../materials'
import type { PhysicsApi, PhysicsBody, PhysicsImpulseJoint, PhysicsWorldSink } from '../core/physics-api'
import { GameConfig } from '../config'
import type { PhysicsBinding, BumperVisual, BumperView } from '../game-elements/types'
import { MagnetBank, type MagnetCapture } from '../table/magnet-bank'
import { CATCHER_TARGET_ID, TargetBank, type TargetHit } from '../table/target-bank'
import { authorDeathZone, authorPlungerBody, PLUNGER_REST_Z, type PlayfieldPins } from '../table/table-colliders'
import { playfieldBumpers, playfieldPins, type TablePlayfield } from '../table/playfield'
import { FlipperBuilder } from './object-flippers'
import { BumperBuilder } from './object-bumpers'
import { WallBuilder } from './object-walls'
import { RailBuilder } from './object-rails'
import { PachinkoBuilder } from './object-pachinko'
import { PlayfieldBuilder } from './object-playfield'
import { DecorationBuilder } from './object-decoration'
import { LaneSensorBuilder, type LaneSensorDef } from './object-lane-sensors'
import type { GameObjectRefs } from './object-types'
import type { PinLattice, SeededPinField } from '../cascade/daily-cascade-layout'

export class GameObjects {
  private scene: Scene
  private world: PhysicsWorldSink
  private rapier: PhysicsApi
  private config: typeof GameConfig
  /** Shared with `BallPresentation` (`getBindings`): never replaced while the table lives, only mutated. */
  private readonly bindings: PhysicsBinding[] = []
  private bumperVisuals: BumperVisual[] = []
  private bumperBodies: PhysicsBody[] = []
  /** Targets' up / respawn state (`TargetBank`, shared with the headless replay table, #528). */
  private readonly targets = new TargetBank(() => this.config.gameplay.targetRespawnTime)
  /** Magnets' pulses and holds (`MagnetBank`, shared the same way). */
  private readonly magnets = new MagnetBank((i, on) => this.playfieldBuilder.showMagnet(this.magnetMeshes[i]!, on))
  /**
   * Every pachinko pin collider's body. The lattice mesh is bound to the first only (one binding
   * per lattice), so the table enable/disable and the C++ export walk this list for the rest.
   */
  private pinBodies: PhysicsBody[] = []
  /**
   * Side and flipper-area rail colliders, from the gameplay build. Their meshes (and bindings)
   * only arrive with the cosmetic pass, so the table enable/disable and the C++ export walk this
   * list: the owner exports only what is in scope when the table changes.
   */
  private railBodies: PhysicsBody[] = []
  private targetMeshes: Mesh[] = []
  private magnetMeshes: Mesh[] = []
  private flipperLeftJoint: PhysicsImpulseJoint | null = null
  private flipperRightJoint: PhysicsImpulseJoint | null = null
  private deathZoneBody: PhysicsBody | null = null
  private plungerBody: PhysicsBody | null = null
  private plungerRestZ = PLUNGER_REST_Z
  private pinballMeshes: AbstractMesh[] = []
  private tableBodiesEnabled = true

  // Sub-builders
  private flipperBuilder: FlipperBuilder
  private bumperBuilder: BumperBuilder
  private wallBuilder: WallBuilder
  private railBuilder: RailBuilder
  private pachinkoBuilder: PachinkoBuilder
  private playfieldBuilder: PlayfieldBuilder
  private decorationBuilder: DecorationBuilder
  private laneSensorBuilder: LaneSensorBuilder

  // References
  private refs: GameObjectRefs = {
    flippers: new Map(),
    bumpers: new Map(),
    walls: [],
    rails: [],
    pins: []
  }

  constructor(
    scene: Scene,
    world: PhysicsWorldSink,
    rapier: PhysicsApi,
    config: typeof GameConfig
  ) {
    this.scene = scene
    this.world = world
    this.rapier = rapier
    this.config = config

    this.flipperBuilder = new FlipperBuilder(scene, world, rapier, config)
    this.bumperBuilder = new BumperBuilder(scene, world, rapier)
    this.wallBuilder = new WallBuilder(scene, world, rapier, config)
    this.railBuilder = new RailBuilder(scene, world, rapier, config)
    this.pachinkoBuilder = new PachinkoBuilder(scene, world, rapier, config)
    this.playfieldBuilder = new PlayfieldBuilder(scene, world, rapier)
    this.decorationBuilder = new DecorationBuilder(scene, world, rapier, config)
    this.laneSensorBuilder = new LaneSensorBuilder(world, rapier)
  }

  createCabinetDecoration(): void {
    this.decorationBuilder.createCabinetDecoration()
    // Collect bindings and meshes from decoration builder
    this.bindings.push(...this.decorationBuilder.getBindings())
    this.pinballMeshes.push(...this.decorationBuilder.getPinballMeshes())
  }

  createGround(): void {
    const ground = this.wallBuilder.createGround()
    if (ground.binding) {
      this.bindings.push(ground.binding)
    }
    this.pinballMeshes.push(...ground.meshes)
  }

  createFlipperRamps(): void {
    const result = this.railBuilder.createFlipperRamps()
    this.pinballMeshes.push(...result.meshes)
  }

  createWalls(): void {
    const result = this.wallBuilder.createWalls()
    this.bindings.push(...result.bindings)
    this.pinballMeshes.push(...result.meshes)
    this.refs.walls = result.meshes
  }

  createDrainRails(): void {
    const result = this.railBuilder.createDrainRails()
    this.pinballMeshes.push(...result.meshes)
  }

  /** Side and flipper-area rail colliders; their meshes come later with the cabinet decoration. */
  createRailColliders(): void {
    this.railBodies = this.decorationBuilder.createRailColliders()
  }

  createDeathZone(): void {
    this.deathZoneBody = authorDeathZone(this.world, this.rapier)

    const deathZoneVis = MeshBuilder.CreateBox('deathZoneVis', { width: 40, height: 0.1, depth: 4 }, this.scene)
    deathZoneVis.position.set(0, -2, -14)
    const deathMat = createStandardMaterial(this.scene, 'deathMat')
    deathMat.emissiveColor = Color3.Red()
    deathMat.alpha = 0.2
    deathZoneVis.material = deathMat
  }

  createLaneSensors(): void {
    this.laneSensorBuilder.createLaneSensors()
  }

  /**
   * Create a kinematic plunger body that physically strikes the ball on launch.
   * The plunger tip sits at x=10.5, y=0.5, z=plungerRestZ (aligned with ball spawn lane).
   * During charge, it pulls back (z decreases). On release, it snaps forward to strike.
   */
  createPlungerBody(): void {
    // Plunger tip rests just behind the ball spawn (ball spawns at z=-9)
    this.plungerBody = authorPlungerBody(this.world, this.rapier, this.plungerRestZ)
  }

  getPlungerBody(): PhysicsBody | null {
    return this.plungerBody
  }

  getPlungerRestZ(): number {
    return this.plungerRestZ
  }

  /**
   * Create the visible plunger rod, knob and related lane visuals synchronously
   * as part of core gameplay (not deferred to cosmetic cabinet decoration).
   * This ensures the launcher/plunger input controls have visible response
   * immediately on game start.
   */
  createPlungerVisuals(): void {
    const matLib = getMaterialLibrary(this.scene)
    const chromeMat = matLib.getChromeMaterial()
    const blackPlasticMat = matLib.getBlackPlasticMaterial()

    // Shooter housing
    const shooterHousing = MeshBuilder.CreateCylinder('shooterHousing', {
      diameter: 1.2,
      height: 6,
      tessellation: 16
    }, this.scene)
    shooterHousing.rotation.x = Math.PI / 2
    shooterHousing.position.set(10.5, -0.2, -10)
    shooterHousing.material = chromeMat

    // Shooter rod (the plunger) - animated by input actions
    const shooterRod = MeshBuilder.CreateCylinder('shooterRod', {
      diameter: 0.4,
      height: 5,
      tessellation: 12
    }, this.scene)
    shooterRod.rotation.x = Math.PI / 2
    shooterRod.position.set(10.5, -0.2, -10)
    const rodMat = createStandardMaterial(this.scene, 'rodMat')
    rodMat.diffuseColor = new Color3(0.7, 0.7, 0.8)
    rodMat.specularColor = new Color3(1, 1, 1)
    shooterRod.material = rodMat

    // Plunger handle (knob at the end) - animated by input actions
    const plungerKnob = MeshBuilder.CreateCylinder('plungerKnob', {
      diameter: 1.5,
      height: 0.8,
      tessellation: 16
    }, this.scene)
    plungerKnob.rotation.x = Math.PI / 2
    plungerKnob.position.set(10.5, -0.2, -13)
    plungerKnob.material = blackPlasticMat

    // Shooter spring (coiled detail)
    const spring = MeshBuilder.CreateTorus('shooterSpring', {
      diameter: 0.8,
      thickness: 0.15,
      tessellation: 16
    }, this.scene)
    spring.position.set(10.5, -0.2, -11.5)
    spring.rotation.x = Math.PI / 2
    const springMat = createStandardMaterial(this.scene, 'springMat')
    springMat.diffuseColor = new Color3(0.5, 0.5, 0.6)
    spring.material = springMat

    // Plunger lane guide rail
    const laneGuide = MeshBuilder.CreateBox('laneGuide', { width: 0.3, height: 1.5, depth: 12 }, this.scene)
    laneGuide.position.set(8.2, -0.3, -8)
    laneGuide.material = chromeMat

    // Track the meshes so they can be disposed with game objects
    this.pinballMeshes.push(shooterHousing, shooterRod, plungerKnob, spring, laneGuide)
  }

  createFlippers(): { left: PhysicsImpulseJoint; right: PhysicsImpulseJoint } {
    const result = this.flipperBuilder.createFlippers()
    
    for (const [key, value] of result.flippers) {
      this.refs.flippers.set(key, value)
    }
    this.bindings.push(...result.bindings)
    this.pinballMeshes.push(...result.meshes)
    
    this.flipperLeftJoint = result.leftJoint
    this.flipperRightJoint = result.rightJoint

    return {
      left: this.flipperLeftJoint,
      right: this.flipperRightJoint
    }
  }

  createBumpers(specs?: { x: number; z: number; color: string; scale: number }[]): void {
    const result = this.bumperBuilder.createBumpers(specs)
    for (const [key, value] of result.bumpers) {
      this.refs.bumpers.set(key, value)
    }
    this.bindings.push(...result.bindings)
    this.bumperBodies.push(...result.bumperBodies)
    this.bumperVisuals.push(...result.bumperVisuals)
    this.pinballMeshes.push(...result.meshes)
  }

  createPachinkoField(
    center?: Vector3,
    width?: number,
    height?: number,
    pinPositions?: { x: number; z: number }[],
    pinLattice?: PinLattice,
    seededField?: SeededPinField,
    playfield?: PlayfieldPins,
  ): void {
    const result = this.pachinkoBuilder.createPachinkoField(center, width, height, pinPositions, pinLattice, seededField, playfield)
    this.bindings.push(...result.bindings)
    for (const body of result.targetBodies) this.targets.add(body, { id: CATCHER_TARGET_ID })
    this.targetMeshes.push(...result.targetMeshes)
    this.pinballMeshes.push(...result.meshes)
    this.pinBodies.push(...result.pinBodies)
    this.refs.pins = result.pins
  }

  /** A machine playfield's elements that are neither bumpers nor pins (#658). */
  private createPlayfieldElements(playfield: TablePlayfield): void {
    const walls = this.playfieldBuilder.createWalls(playfield)
    const targets = this.playfieldBuilder.createTargets(playfield)
    for (const { binding, spec } of targets) {
      this.targets.add(binding.rigidBody, spec)
      this.targetMeshes.push(binding.mesh)
    }
    // Bound like the walls: a binding is what puts a table body in the C++ export.
    const bindings = [...walls, ...targets.map((t) => t.binding)]
    this.bindings.push(...bindings)
    this.pinballMeshes.push(...bindings.map((b) => b.mesh))
    // Nothing to sync on a ring, so no binding: `getWasmExportBodies` asks the magnets for their bodies.
    for (const { mesh, rigidBody, spec } of this.playfieldBuilder.createMagnets(playfield)) {
      this.pinballMeshes.push(mesh)
      if (!rigidBody) continue
      this.magnets.add(rigidBody, spec)
      this.magnetMeshes.push(mesh)
    }
  }

  /**
   * Dispose and recreate bumpers + pachinko pins from a Daily Cascade layout, or from a machine's
   * playfield with its other elements (or vanilla defaults when both are null). Does not touch
   * walls/flippers/lanes/slingshots. `HeadlessTable.rebuildMutableToys` authors the same bodies in
   * the same order.
   */
  rebuildMutableToys(layout: import('../cascade/daily-cascade-layout').TableLayout | null, playfield: TablePlayfield | null = null): void {
    // BumperBuilder toys have holograms; slingshots do not — preserve slingshot visuals/bodies
    const slingshotVisuals = this.bumperVisuals.filter((v) => !v.hologram)
    const slingshotBodies = new Set(slingshotVisuals.map((v) => v.body))

    this.bumperBuilder.dispose()
    this.pachinkoBuilder.dispose()
    this.playfieldBuilder.dispose()

    this.pinballMeshes = this.pinballMeshes.filter((m) => !m.isDisposed())
    // In place: `BallPresentation` holds this very array, and a new one would leave every ball spawned
    // after a rebuild without pose sync.
    const kept = this.bindings.filter(
      (b) => !b.mesh.isDisposed() && !!this.world.getRigidBody(b.rigidBody.handle),
    )
    this.bindings.length = 0
    this.bindings.push(...kept)
    this.bumperVisuals = slingshotVisuals
    this.bumperBodies = this.bumperBodies.filter(
      (b) => slingshotBodies.has(b) && !!this.world.getRigidBody(b.handle),
    )
    this.refs.bumpers.clear()
    this.targets.clear()
    this.targetMeshes = []
    this.magnets.clear()
    this.magnetMeshes = []
    this.pinBodies = []
    this.refs.pins = []

    if (layout) {
      this.createBumpers(layout.bumpers)
      this.createPachinkoField(undefined, undefined, undefined, layout.pins, layout.pinLattice, layout.pinField)
    } else if (playfield) {
      this.createBumpers(playfieldBumpers(playfield))
      this.createPachinkoField(undefined, undefined, undefined, undefined, undefined, undefined, playfieldPins(playfield))
      this.createPlayfieldElements(playfield)
    } else {
      this.createBumpers()
      this.createPachinkoField()
    }
  }

  createSlingshots(): void {
    const result = this.wallBuilder.createSlingshots()
    this.bindings.push(...result.bindings)
    this.bumperBodies.push(...result.bumperBodies)
    this.bumperVisuals.push(...result.bumperVisuals)
    this.pinballMeshes.push(...result.meshes)
  }

  updateBumpers(dt: number, view?: BumperView): void {
    this.bumperBuilder.updateBumpers(dt, this.bumperVisuals, view)
  }

  updateTargets(dt: number): void {
    this.targets.update(
      dt,
      (i) => this.showTarget(i, true),
      (i) => {
        if (this.targets.drops(i)) return
        const pulse = Math.sin(performance.now() * 0.005) * 0.1 + 1
        this.targetMeshes[i]!.scaling.set(pulse, pulse, pulse)
      },
    )
  }

  activateBumperHit(body: PhysicsBody): void {
    const vis = this.bumperVisuals.find(v => v.body === body)
    if (vis) {
      vis.hitTime = 0.2
    }
  }

  setBumperState(state: 'IDLE' | 'REACH' | 'FEVER' | 'JACKPOT' | 'ADVENTURE'): void {
    this.bumperBuilder.setBumperState(state, this.bumperVisuals)
  }

  updateBumperColors(mapColorHex: string): void {
    this.bumperBuilder.updateBumperColors(mapColorHex, this.bumperVisuals)
  }

  deactivateTarget(body: PhysicsBody): TargetHit | null {
    const hit = this.targets.deactivate(body)
    if (hit) this.showTarget(hit.index, false)
    return hit
  }

  resetTargetBank(bank: string): void {
    this.targets.resetBank(bank, (i) => this.showTarget(i, true))
  }

  setMagnet(id: string, ticks: number | null): void {
    this.magnets.set(id, ticks)
  }

  updateMagnets(balls: readonly PhysicsBody[]): readonly MagnetCapture[] {
    return this.magnets.update(balls)
  }

  /** A run starts: targets up, magnets off. */
  resetPlayfield(): void {
    this.magnets.reset()
    this.targets.reset()
    this.targetMeshes.forEach((m, i) => {
      this.showTarget(i, true)
      m.scaling.set(1, 1, 1)
    })
  }

  /** A playfield target drops into the deck and goes dark; the catcher disappears. */
  private showTarget(index: number, up: boolean): void {
    const mesh = this.targetMeshes[index]!
    if (this.targets.drops(index)) this.playfieldBuilder.showTarget(mesh, up)
    else mesh.isVisible = up
  }

  getBindings(): PhysicsBinding[] {
    return this.bindings
  }

  getBumperBodies(): PhysicsBody[] {
    return this.bumperBodies
  }

  getBumperVisuals(): BumperVisual[] {
    return this.bumperVisuals
  }

  getTargetBodies(): PhysicsBody[] {
    return this.targets.bodies
  }

  getDeathZoneBody(): PhysicsBody | null {
    return this.deathZoneBody
  }

  /**
   * Table bodies the C++ owner simulates (#412): everything with a mesh
   * binding (walls, slingshots, bumpers, pachinko pins and targets), the
   * decoration rails, the lane rollover sensors and the drain.
   *
   * Held out: RailBuilder's rails and guards, and the plunger body. They were
   * authored against the Rapier table surface (the LCD ground's top, y = -0.9),
   * where the ball rolls beneath them; the owner's ground plane is y = 0, and
   * exported unchanged they close the plunger lane. They stay recorded (and
   * listed by `WasmOwner.getTableUnsupported()`) until they are calibrated for
   * the owner plane. (The ball traps and MagSpin's well — a C++ axis-pull force
   * field, not geometry — join the scope in GamePhysicsController.)
   */
  getWasmExportBodies(): PhysicsBody[] {
    const bodies = this.bindings.map((b) => b.rigidBody)
    bodies.push(...this.pinBodies)
    bodies.push(...this.railBodies)
    bodies.push(...this.laneSensorBuilder.getBodies())
    bodies.push(...this.magnets.bodies())
    if (this.deathZoneBody) bodies.push(this.deathZoneBody)
    return bodies
  }

  getLaneSensors(): LaneSensorDef[] {
    return this.laneSensorBuilder.getSensors()
  }

  getFlipperJoints(): { left: PhysicsImpulseJoint | null; right: PhysicsImpulseJoint | null } {
    return {
      left: this.flipperLeftJoint,
      right: this.flipperRightJoint
    }
  }

  getPinballMeshes(): AbstractMesh[] {
    return this.pinballMeshes
  }

  areTableBodiesEnabled(): boolean {
    return this.tableBodiesEnabled
  }

  setTableBodiesEnabled(enabled: boolean): void {
    this.tableBodiesEnabled = enabled
    const bodies = new Set<PhysicsBody>()

    for (const binding of this.bindings) {
      bodies.add(binding.rigidBody)
    }
    for (const body of this.bumperBodies) {
      bodies.add(body)
    }
    for (const body of this.pinBodies) {
      bodies.add(body)
    }
    for (const body of this.railBodies) {
      bodies.add(body)
    }
    // Targets know which of them are down.
    for (const body of this.targets.bodies) {
      bodies.delete(body)
    }
    this.targets.setTableEnabled(enabled)
    this.magnets.setTableEnabled(enabled)
    for (const flipper of this.refs.flippers.values()) {
      bodies.add(flipper.body)
    }
    if (this.deathZoneBody) {
      bodies.add(this.deathZoneBody)
    }
    if (this.plungerBody) {
      bodies.add(this.plungerBody)
    }
    for (const body of this.laneSensorBuilder.getBodies()) {
      bodies.add(body)
    }

    for (const body of bodies) {
      if (this.world.getRigidBody(body.handle)) {
        body.setEnabled(enabled)
      }
    }
  }

  getFlipper(name: string): { mesh: TransformNode; body: PhysicsBody; joint: PhysicsImpulseJoint } | undefined {
    return this.refs.flippers.get(name)
  }

  getAllFlippers(): Map<string, { mesh: TransformNode; body: PhysicsBody; joint: PhysicsImpulseJoint }> {
    return this.refs.flippers
  }

  getBumper(name: string): Mesh | undefined {
    return this.refs.bumpers.get(name)
  }

  getAllBumpers(): Map<string, Mesh> {
    return this.refs.bumpers
  }

  addBinding(binding: PhysicsBinding): void {
    this.bindings.push(binding)
  }

  removeBinding(rigidBody: PhysicsBody): void {
    const idx = this.bindings.findIndex(b => b.rigidBody === rigidBody)
    if (idx !== -1) {
      this.bindings[idx]!.mesh.dispose()
      this.bindings.splice(idx, 1)
    }
  }

  dispose(): void {
    this.flipperBuilder.dispose()
    this.bumperBuilder.dispose()
    this.wallBuilder.dispose()
    this.railBuilder.dispose()
    this.pachinkoBuilder.dispose()
    this.playfieldBuilder.dispose()
    this.decorationBuilder.dispose()
    this.laneSensorBuilder.dispose()

    if (this.deathZoneBody && this.world.getRigidBody(this.deathZoneBody.handle)) {
      this.world.removeRigidBody(this.deathZoneBody)
    }
    this.deathZoneBody = null

    if (this.plungerBody && this.world.getRigidBody(this.plungerBody.handle)) {
      this.world.removeRigidBody(this.plungerBody)
    }
    this.plungerBody = null

    this.pinballMeshes.forEach(m => {
      if (!m.isDisposed()) {
        m.dispose()
      }
    })
    this.bindings.length = 0
    this.bumperVisuals = []
    this.bumperBodies = []
    this.targets.clear()
    this.targetMeshes = []
    this.magnets.clear()
    this.magnetMeshes = []
    this.pinBodies = []
    this.railBodies = []
    this.pinballMeshes = []
    this.refs.flippers.clear()
    this.refs.bumpers.clear()
    this.refs.walls = []
    this.refs.rails = []
    this.refs.pins = []
    this.flipperLeftJoint = null
    this.flipperRightJoint = null
  }
}
