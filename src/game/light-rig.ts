/**
 * Every light in the scene (#657). `planLights` (light-plan.ts) decides which of them a tier and a
 * light budget turn on; this creates them, orders them and holds every material to the budget. The two
 * shadow twins are the one exception to "creates": `ShadowRig` owns them and takes its priorities from
 * the same plan. ESLint bans light constructors anywhere else.
 *
 * All of them exist before the first mesh and none is created or disposed during play. The number and
 * type of a mesh's lights are part of its shader, so a light that came and went with a ball or a zone
 * would recompile every lit material. What changes at runtime is a light's values: systems write
 * `intensity`, `diffuse` and `position` on the light they are handed.
 */

import { DirectionalLight } from '@babylonjs/core/Lights/directionalLight'
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight'
import type { Light } from '@babylonjs/core/Lights/light'
import { PointLight } from '@babylonjs/core/Lights/pointLight'
import { SceneLoader } from '@babylonjs/core/Loading/sceneLoader'
import type { Engine } from '@babylonjs/core/Engines/engine'
import type { WebGPUEngine } from '@babylonjs/core/Engines/webgpuEngine'
import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import type { Scene } from '@babylonjs/core/scene'
import { LIGHTING, PALETTE, SURFACES, color, type QualityTier } from '../game-elements/visual-language'
import { applyLightBudget, computeLightBudget, type LightCappedMaterial } from '../materials/light-budget'
import { byRenderPriority, LIGHT_PRIORITY, planLights, type LightPlan, type RigLightId } from './light-plan'

/**
 * The room's own dim ambient, folded into the fill hemisphere. It used to be a second hemispheric
 * light, one of the few a material can bind, for a tint of a few percent.
 */
const ROOM_AMBIENT = { color: '#1a1a3e', ground: '#0a0a12', intensity: 0.15 } as const
/** The room ambient relative to the fill light, whose intensity the merged light keeps. */
const ROOM_SHARE = ROOM_AMBIENT.intensity / LIGHTING.FILL.intensity

/** The lights `LightRig` creates itself (the twins are `ShadowRig`'s). */
type OwnLightId = Exclude<RigLightId, 'keyStatic' | 'keyDynamic'>

/** Uniform buffers one shader stage may bind, or null when the engine does not say (no UBO support). */
export function uniformBuffersPerStage(engine: Engine | WebGPUEngine): number | null {
  if (engine.isWebGPU) return engine.getCaps().maxUniformBuffersPerShaderStage ?? null
  const webgl = engine as Engine
  const gl = webgl.supportsUniformBuffers ? webgl._gl : null
  if (!gl) return null
  return Math.min(
    gl.getParameter(gl.MAX_VERTEX_UNIFORM_BLOCKS) as number,
    gl.getParameter(gl.MAX_FRAGMENT_UNIFORM_BLOCKS) as number,
  )
}

export class LightRig {
  readonly key: DirectionalLight
  readonly rim: DirectionalLight
  readonly bounce: PointLight
  /** Follows the main ball (`BallPresentation`); dark while there is none. */
  readonly ball: PointLight
  /** The cabinet's edge LEDs as one light: they always shared a colour and an intensity (`CabinetLighting`). */
  readonly edge: PointLight
  readonly underCabinet: PointLight
  private readonly hemi: HemisphericLight

  private readonly scene: Scene
  private readonly own: Readonly<Record<OwnLightId, Light>>
  private currentPlan: LightPlan
  private readonly undo: Array<() => void> = []

  constructor(scene: Scene, tier: QualityTier, uniformBuffers: number | null) {
    this.scene = scene
    this.currentPlan = planLights(tier, computeLightBudget(uniformBuffers))

    this.hemi = new HemisphericLight('hemiLight', new Vector3(0.2, 1, 0.1), scene)
    this.hemi.intensity = LIGHTING.FILL.intensity
    this.setFill(LIGHTING.FILL.color)
    color(SURFACES.VOID).addToRef(color(ROOM_AMBIENT.ground).scale(ROOM_SHARE), this.hemi.groundColor)
    this.hemi.specular.scaleInPlace(1 + ROOM_SHARE)

    this.key = new DirectionalLight('keyLight', new Vector3(-0.6, -0.8, 0.2), scene)
    this.key.intensity = LIGHTING.KEY.intensity
    this.key.diffuse = color(LIGHTING.KEY.color)
    this.key.position = new Vector3(-15, 25, -15)

    this.rim = new DirectionalLight('rimLight', new Vector3(0.2, -0.3, 0.9), scene)
    this.rim.intensity = LIGHTING.RIM.intensity
    this.rim.diffuse = color(LIGHTING.RIM.color)
    this.rim.position = new Vector3(5, 12, -25)

    this.bounce = this.point('bounceLight', new Vector3(0, -2, 5), 20)
    this.bounce.intensity = LIGHTING.BOUNCE.intensity
    this.bounce.diffuse = color(LIGHTING.BOUNCE.color)

    this.ball = this.point('ballLight', Vector3.Zero(), 5)
    this.ball.diffuse = color(PALETTE.CYAN)

    this.edge = this.point('edgeLight', new Vector3(0, 12, 15), 25)
    this.underCabinet = this.point('underCabinetGlow', new Vector3(0, -2, 8), 30)

    this.own = {
      hemi: this.hemi,
      key: this.key,
      rim: this.rim,
      bounce: this.bounce,
      ball: this.ball,
      edge: this.edge,
      underCabinet: this.underCabinet,
    }
    for (const [id, light] of this.ownLights()) {
      // Before the priority: Babylon re-sorts the scene's lights on that write, shadow casters first.
      light.shadowEnabled = false
      light.renderPriority = LIGHT_PRIORITY[id]
      light.setEnabled(this.currentPlan.lights.has(id))
    }
    this.installMaterialBudget()
  }

  /** A point light that is dark until its owner writes an intensity. */
  private point(name: string, position: Vector3, range: number): PointLight {
    const light = new PointLight(name, position, this.scene)
    light.intensity = 0
    light.range = range
    return light
  }

  private ownLights(): Array<[OwnLightId, Light]> {
    return Object.entries(this.own) as Array<[OwnLightId, Light]>
  }

  get plan(): LightPlan {
    return this.currentPlan
  }

  /** The fill light's sky colour; the room ambient stays on top of it. */
  setFill(hex: string): void {
    color(hex).addToRef(color(ROOM_AMBIENT.color).scale(ROOM_SHARE), this.hemi.diffuse)
  }

  /** Turn lights on or off for `tier`. The caller has already thawed the frozen materials. */
  applyTier(tier: QualityTier): void {
    this.currentPlan = planLights(tier, this.currentPlan.budget)
    let changed = false
    for (const [id, light] of this.ownLights()) {
      const on = this.currentPlan.lights.has(id)
      if (light.isEnabled() === on) continue
      light.setEnabled(on)
      changed = true
    }
    if (!changed) return
    // Babylon appends an enabled light to each mesh's list; meshes added later list it in scene order.
    // Two orders of the same lights are two shaders for one material.
    for (const mesh of this.scene.meshes) mesh.lightSources.sort(byRenderPriority)
  }

  /** Hold `materials` to the budget; the frozen set calls this before each freeze. */
  readonly applyBudget = (materials: Iterable<LightCappedMaterial>): void => {
    applyLightBudget(materials, this.currentPlan.budget)
  }

  /**
   * Materials start at Babylon's cap of 4, and its glTF loader raises all of them to
   * `scene.lights.length` after each load, which on WebGL2 can overflow the uniform-block limit and break
   * every compile (#427). Set the budget on each new material and again whenever a loader changes
   * state: READY fires right after the raise, before the next render.
   */
  private installMaterialBudget(): void {
    const { scene } = this
    const applyToAll = (): void => this.applyBudget(scene.materials as LightCappedMaterial[])
    applyToAll()
    const added = scene.onNewMaterialAddedObservable.add((material) => this.applyBudget([material as LightCappedMaterial]))
    this.undo.push(() => scene.onNewMaterialAddedObservable.remove(added))

    type StatefulLoader = { onLoaderStateChangedObservable?: { add(cb: () => void): unknown; remove(o: unknown): boolean } }
    const activated = SceneLoader.OnPluginActivatedObservable.add((plugin) => {
      const states = (plugin as typeof plugin & StatefulLoader).onLoaderStateChangedObservable
      if (!states) return
      const observer = states.add(applyToAll)
      this.undo.push(() => states.remove(observer))
    })
    this.undo.push(() => SceneLoader.OnPluginActivatedObservable.remove(activated))
  }

  dispose(): void {
    for (const undo of this.undo.splice(0)) undo()
    for (const [, light] of this.ownLights()) light.dispose()
  }
}
