/**
 * Key-light shadows as two generators: a static one for the cabinet, rendered once per
 * StaticSceneGate refreeze, and a small dynamic one for everything that moves.
 *
 * Babylon binds one shadow generator per light (per camera), so two generators on the key light
 * would silently replace each other. The rig therefore puts them on two twins of the key light and
 * splits the key light's intensity between the twins (see `DYNAMIC_LIGHT_SHARE`). The twins light
 * only the shadow *receivers*, and the key light skips them, so a receiver gets the key light's full
 * intensity as before and nothing else in the scene pays for a second light or a shadow sampler.
 * The receivers are the playfield (`ground`) and the flipper glow strip: no other mesh sets
 * `receiveShadows`.
 *
 * Staticness is the gate's call, not the rig's: the rig is a `StaticSceneTarget`. A `shadows`
 * invalidation (cabinet load, track build, quality tier) puts the static map back on every frame;
 * the refreeze, once the static casters' shaders are compiled, renders it once more and stops.
 * Without a gate (its chunk not loaded yet) the static map simply renders every frame, as the single
 * generator did.
 */

import { DirectionalLight } from '@babylonjs/core/Lights/directionalLight'
import { ShadowGenerator } from '@babylonjs/core/Lights/Shadows/shadowGenerator'
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh'
import type { Scene } from '@babylonjs/core/scene'
import type { StaticSceneInvalidation, StaticSceneTarget } from '../core/static-scene-gate'
import type { QualityTier } from '../game-elements/visual-language'
import { byRenderPriority, LIGHT_PRIORITY } from './light-plan'
import {
  applyShadowSettings,
  resolveDynamicShadowSettings,
  resolveStaticShadowSettings,
  splitKeyIntensity,
  type ShadowSettings,
} from './shadow-config'

/** `RenderTargetTexture.refreshRate`: 0 renders once (until the counter is reset), 1 every frame. */
const RENDER_ONCE = 0
const RENDER_EVERY_FRAME = 1

export class ShadowRig implements StaticSceneTarget {
  readonly name = 'static-shadow-map'
  /** Cabinet casters; renders once per refreeze. Also exposed as `Game.shadowGenerator`. */
  readonly staticGenerator: ShadowGenerator
  /** Balls, flippers, bumpers and the moving obstacles; renders every frame. */
  readonly dynamicGenerator: ShadowGenerator

  private readonly scene: Scene
  private readonly keyLight: DirectionalLight
  private readonly staticLight: DirectionalLight
  private readonly dynamicLight: DirectionalLight
  private readonly receivers: AbstractMesh[] = []
  private staticSettings: ShadowSettings
  private dynamicSettings: ShadowSettings
  private staticLive = true
  private readonly syncObserver: unknown
  private disposed = false

  constructor(scene: Scene, keyLight: DirectionalLight, tier: QualityTier) {
    this.scene = scene
    this.keyLight = keyLight
    this.staticSettings = resolveStaticShadowSettings(tier)
    this.dynamicSettings = resolveDynamicShadowSettings(tier)

    this.staticLight = this.createTwin('keyLightStatic', LIGHT_PRIORITY.keyStatic)
    this.dynamicLight = this.createTwin('keyLightDynamic', LIGHT_PRIORITY.keyDynamic)

    this.staticGenerator = new ShadowGenerator(this.staticSettings.mapSize, this.staticLight)
    applyShadowSettings(this.staticGenerator, this.staticSettings)
    this.dynamicGenerator = new ShadowGenerator(this.dynamicSettings.mapSize, this.dynamicLight)
    applyShadowSettings(this.dynamicGenerator, this.dynamicSettings)

    this.syncObserver = scene.onBeforeRenderObservable.add(() => this.sync())
  }

  private createTwin(name: string, renderPriority: number): DirectionalLight {
    const twin = new DirectionalLight(name, this.keyLight.direction.clone(), this.scene)
    twin.position = this.keyLight.position.clone()
    twin.renderPriority = renderPriority
    // Off until a receiver exists: a light with no `includedOnlyMeshes` lights every mesh.
    twin.setEnabled(false)
    return twin
  }

  /** The dynamic twin's share of the key light follows the key light, which the track themes animate. */
  private sync(): void {
    if (this.receivers.length === 0) return
    const intensity = splitKeyIntensity(this.keyLight.intensity)
    for (const [twin, share] of [
      [this.staticLight, intensity.static],
      [this.dynamicLight, intensity.dynamic],
    ] as const) {
      twin.intensity = share
      twin.diffuse.copyFrom(this.keyLight.diffuse)
      twin.specular.copyFrom(this.keyLight.specular)
      twin.direction.copyFrom(this.keyLight.direction)
      twin.position.copyFrom(this.keyLight.position)
    }
  }

  // ---- Receivers ---------------------------------------------------------------------------

  /** `mesh` receives both generators' shadows. The key light stops lighting it; the twins take over. */
  addReceiver(mesh: AbstractMesh): void {
    if (this.disposed || this.receivers.includes(mesh)) return
    mesh.receiveShadows = true
    this.receivers.push(mesh)
    this.syncReceiverLists()
    mesh.onDisposeObservable.addOnce(() => this.removeReceiver(mesh))
  }

  private removeReceiver(mesh: AbstractMesh): void {
    const index = this.receivers.indexOf(mesh)
    if (index === -1) return
    this.receivers.splice(index, 1)
    if (!this.disposed) this.syncReceiverLists()
  }

  private syncReceiverLists(): void {
    const receivers = [...this.receivers]
    this.staticLight.includedOnlyMeshes = receivers
    this.dynamicLight.includedOnlyMeshes = [...receivers]
    this.keyLight.excludedMeshes = [...receivers]
    const active = receivers.length > 0
    this.staticLight.setEnabled(active)
    this.dynamicLight.setEnabled(active)
    // Babylon appends a light that starts to affect a mesh; the plan wants the twins first.
    for (const mesh of receivers) mesh.lightSources.sort(byRenderPriority)
    if (active) this.sync()
  }

  getReceivers(): readonly AbstractMesh[] {
    return this.receivers
  }

  // ---- Casters -----------------------------------------------------------------------------

  /** Cabinet-like geometry that never moves while the static map is frozen. */
  addStaticCaster(mesh: AbstractMesh, includeDescendants = false): void {
    this.staticGenerator.addShadowCaster(mesh, includeDescendants)
  }

  /** Anything that moves, scales or spins: balls, flippers, bumpers, obstacle assemblies. */
  addDynamicCaster(mesh: AbstractMesh, includeDescendants = false): void {
    this.dynamicGenerator.addShadowCaster(mesh, includeDescendants)
  }

  // ---- Quality tier ------------------------------------------------------------------------

  /**
   * Re-point both generators at `tier`. Switching a filter marks every receiving material
   * light-dirty, so it recompiles on the next frame; a tier that maps to the settings already
   * running changes nothing. `reduced` is the graphics governor's shadow rung. The caller has already raised a `shadows` invalidation.
   */
  applyTier(tier: QualityTier, reduced = false): void {
    const staticNext = resolveStaticShadowSettings(tier, reduced)
    const staticCurrent = this.staticSettings
    if (staticNext.technique !== staticCurrent.technique || staticNext.mapSize !== staticCurrent.mapSize) {
      applyShadowSettings(this.staticGenerator, staticNext)
      if (staticNext.mapSize !== staticCurrent.mapSize) this.staticGenerator.mapSize = staticNext.mapSize
      this.staticSettings = staticNext
    }
    const dynamicNext = resolveDynamicShadowSettings(tier, reduced)
    const resized = dynamicNext.mapSize !== this.dynamicSettings.mapSize
    if (resized || dynamicNext.pcfQuality !== this.dynamicSettings.pcfQuality) {
      applyShadowSettings(this.dynamicGenerator, dynamicNext)
      if (resized) this.dynamicGenerator.mapSize = dynamicNext.mapSize
      this.dynamicSettings = dynamicNext
    }
  }

  // ---- StaticSceneTarget -------------------------------------------------------------------

  thaw(invalidation: StaticSceneInvalidation): void {
    if (invalidation.shadows) this.setStaticLive(true)
  }

  refreeze(): void {
    this.setStaticLive(false)
  }

  /**
   * False until every static caster can draw into the shadow map. A once-rendered map built while a
   * caster's depth shader is still compiling leaves that caster out until the next refresh.
   */
  canRefreeze(): boolean {
    const map = this.staticGenerator.getShadowMap()
    const ready = map?.customIsReadyFunction
    if (!map || !ready) return true
    return (map.renderList ?? []).every((mesh) => !mesh.isEnabled() || ready(mesh, RENDER_ONCE, true))
  }

  /** Whether the static map renders every frame right now (before the first refreeze, or after a thaw). */
  isStaticLive(): boolean {
    return this.staticLive
  }

  private setStaticLive(live: boolean): void {
    const map = this.staticGenerator.getShadowMap()
    if (!map) return
    if (live) {
      if (this.staticLive) return
      this.staticLive = true
      map.refreshRate = RENDER_EVERY_FRAME
    } else {
      if (!this.staticLive) return
      this.staticLive = false
      // Setting the rate resets Babylon's counter, so the map renders once more, then stops.
      map.refreshRate = RENDER_ONCE
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.scene.onBeforeRenderObservable.remove(this.syncObserver as never)
    this.keyLight.excludedMeshes = this.keyLight.excludedMeshes.filter((m) => !this.receivers.includes(m))
    this.receivers.length = 0
    this.staticGenerator.dispose()
    this.dynamicGenerator.dispose()
    this.staticLight.dispose()
    this.dynamicLight.dispose()
  }
}
