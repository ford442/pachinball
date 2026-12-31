/**
 * Game Renderer — Camera, post-processing, lighting, and environment setup.
 *
 * Extracted from game.ts to keep the orchestrator lean.
 */

import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera'
import { TargetCamera } from '@babylonjs/core/Cameras/targetCamera'
import type { ShadowGenerator } from '@babylonjs/core/Lights/Shadows/shadowGenerator'
// Side-effect: registers ShadowGeneratorSceneComponent on Scene
import '@babylonjs/core/Lights/Shadows/shadowGeneratorSceneComponent'
import { createStandardMaterial } from '../materials/material-basic'
import type { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial'
import { Color3 } from '@babylonjs/core/Maths/math.color'
import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import { Mesh } from '@babylonjs/core/Meshes/mesh'
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder'
import { Scene } from '@babylonjs/core/scene'
import type { SceneInstrumentation } from '@babylonjs/core/Instrumentation/sceneInstrumentation'
import type { EngineInstrumentation } from '@babylonjs/core/Instrumentation/engineInstrumentation'
import { PostProcessManager, type SceneGraphReport } from './game-post-process'
import type { BloomPipelineController } from '../effects/bloom-pipeline-types'
import type { Engine } from '@babylonjs/core/Engines/engine'
import type { WebGPUEngine } from '@babylonjs/core/Engines/webgpuEngine'

import {
  color,
  QualityTier,
  PALETTE,
  SettingsManager,
  type AccessibilityConfig,
  type QualityPreset,
} from '../game-elements'
import { getMaterialLibrary, detectQualityTier } from '../materials'
import { LightRig, uniformBuffersPerStage } from './light-rig'
import { ShadowRig } from './shadow-rig'
import type { StaticSceneGate, StaticSceneTarget } from '../core/static-scene-gate'
import type { FreezableMaterial } from './frozen-material-set'
import type { EventBus } from '../core/event-bus'
import type { FrameScheduler } from '../core/frame-scheduler'
import { formatGpuCapabilities, resolveGpuCapabilities } from '../engine/gpu-capabilities'
import type { GraphicsLevel } from '../engine/graphics-governor'
import type { GraphicsQuality, GraphicsQualityInfo, QualityCeiling } from './graphics-quality'

export interface RendererHost {
  readonly engine: Engine | WebGPUEngine
  /** Aborted when the Game is disposed. */
  readonly signal: AbortSignal
  readonly scene: Scene | null
  readonly accessibility: AccessibilityConfig
  qualityTier: QualityTier
  isCameraFollowMode: boolean
  cameraFollowTransition: number
  readonly cameraFollowTransitionSpeed: number
  tableCam: TargetCamera | null
  bloomPipeline: BloomPipelineController | null
  /** The static generator (cabinet). `shadowRig` owns it and the dynamic one. */
  shadowGenerator: ShadowGenerator | null
  dynamicShadowGenerator: ShadowGenerator | null
  shadowRig: ShadowRig | null
  readonly staticSceneGate?: Pick<StaticSceneGate, 'invalidate'> | null
  lightRig: LightRig | null
  showDebugUI: boolean
  sceneInstrumentation: SceneInstrumentation | null
  engineInstrumentation: EngineInstrumentation | null
  eventBus?: EventBus
  postProcessDegraded: boolean
  /** Optional EffectsSystem hook for quality sync and bloom teardown. */
  effects?: {
    setPipeline(pipeline: BloomPipelineController | null): void
    setQualityTier(tier: QualityTier): void
    setReducedEffects(reduced: boolean): void
  } | null
}

export class GameRenderer {
  private readonly host: RendererHost
  private readonly postProcess: PostProcessManager
  private _resizeObserver: ResizeObserver | null = null
  private quality: GraphicsQuality | null = null
  private qualityRequested = false
  private detectedTier: QualityTier = QualityTier.MEDIUM
  private preset: QualityPreset | QualityTier = 'auto'
  /** The most that may be drawn. The governor steps below it and back, never above. */
  private ceiling: { tier: QualityTier; heavyPasses: boolean } = { tier: QualityTier.MEDIUM, heavyPasses: false }
  private reducedShadows = false
  private _lastResizeWidth = 0
  private _lastResizeHeight = 0
  /**
   * The allowlist of materials to freeze while the scene is static, each with the reason it is
   * safe. Only collected here; the frozen set that uses it is built by static-scene-install.ts
   * (a lazily loaded chunk), which keeps its code out of the entry chunk. Read frozen-material-set.ts
   * for what may never be added.
   */
  private readonly frozenMaterialCandidates: Array<readonly [FreezableMaterial, string]> = []

  constructor(host: RendererHost) {
    this.host = host
    this.postProcess = new PostProcessManager(host)
  }

  /** Create locked cabinet camera for physical VPin playfield LCD. */
  setupCamera(): void {
    const { scene } = this.host
    if (!scene) return

    const camera = new FreeCamera('cabinetCamera', new Vector3(0, 16, -21), scene)
    camera.setTarget(new Vector3(0, 2, 6))
    camera.fov = 0.85

    this.host.tableCam = camera
    scene.activeCamera = camera
    scene.activeCameras = [camera]
  }

  /**
   * Setup the scene post-process graph: bloom, image processing, sharpen, FXAA and the HIGH-only passes.
   * Call after `setupLighting()`, which decides the tier the graph is planned for.
   */
  setupPostProcessing(): void {
    this.postProcess.setup(this.ceiling.heavyPasses)
  }

  /**
   * The player's Graphics setting. A tier is a ceiling; "Auto" is the detected tier, without the
   * SSAO / SSR / motion blur that only an explicit High asks for.
   */
  setQualityPreset(preset: QualityPreset): void {
    // The pause menu sends every setting on any change; the same pick must not undo the governor's steps.
    if (preset === this.preset) return
    this.preset = preset
    this.setCeiling(this.ceilingFor(preset), preset === 'auto' ? 'player chose Auto' : `player chose ${preset}`)
  }

  /** Make `tier` the ceiling and draw it in full. */
  applyQualityTier(tier: QualityTier): void {
    this.preset = tier
    this.setCeiling(this.ceilingFor(tier), `tier set to ${tier}`)
  }

  private ceilingFor(preset: QualityPreset | QualityTier): { tier: QualityTier; heavyPasses: boolean } {
    const tier = preset === 'auto' ? this.detectedTier : (preset as QualityTier)
    return { tier, heavyPasses: preset === 'high' }
  }

  private setCeiling(ceiling: { tier: QualityTier; heavyPasses: boolean }, reason: string): void {
    this.ceiling = ceiling
    this.draw({ ...ceiling, reducedShadows: false, reducedEffects: false })
    this.quality?.onCeilingChanged(reason)
  }

  /** Draw a level: the one place the tier, the passes, the shadows and the effects change. */
  private draw(level: Omit<GraphicsLevel, 'scale'>): void {
    const tier = level.tier as QualityTier
    const shadowsMove = level.reducedShadows !== this.reducedShadows
    // Before the mutation: a tier change rewrites shader defines and material properties that
    // a frozen scene would not pick up. Re-applying what is drawn already changes nothing.
    if (tier !== this.host.qualityTier || shadowsMove) {
      this.host.staticSceneGate?.invalidate('quality-tier', { materials: true, shadows: true })
    }
    this.reducedShadows = level.reducedShadows
    this.postProcess.applyQualityTier(tier, level.heavyPasses)
    this.host.shadowRig?.applyTier(tier, level.reducedShadows)
    this.host.lightRig?.applyTier(tier)
    this.host.effects?.setReducedEffects(level.reducedEffects)
  }

  /** Accessibility settings changed: the post-process graph re-plans (reduced motion drops bloom, sharpen, vignette). */
  syncAccessibility(): void {
    const heavyBefore = this.postProcess.canRunHeavyPasses()
    this.postProcess.syncAccessibility()
    // Reduced motion takes the HIGH-only passes away, and with them the governor's rung.
    if (this.ceiling.heavyPasses && this.postProcess.canRunHeavyPasses() !== heavyBefore) {
      this.setCeiling(this.ceiling, 'accessibility changed')
    }
  }

  /** The scene post-process graph's plan and, once built, its node list (debug HUD, e2e). */
  getSceneGraphInfo(): SceneGraphReport {
    return this.postProcess.getGraphInfo()
  }

  /** What static-scene-install.ts needs from the renderer: the freeze allowlist and the light budget. */
  getStaticSceneInputs(): {
    frozenMaterials: ReadonlyArray<readonly [FreezableMaterial, string]>
    applyLightBudget: ((materials: FreezableMaterial[]) => void) | undefined
    staticShadows: StaticSceneTarget | null
    /** The governor ignores the hitches of a rebuild. Its chunk may land after the gate's. */
    rebuildWatcher: StaticSceneTarget
  } {
    return {
      staticShadows: this.host.shadowRig,
      rebuildWatcher: {
        name: 'graphics-quality',
        thaw: (invalidation) => this.quality?.thaw(invalidation),
        refreeze: (pending) => this.quality?.refreeze(pending),
      },
      frozenMaterials: this.frozenMaterialCandidates,
      applyLightBudget: this.host.lightRig?.applyBudget,
    }
  }

  /** Create the light rig and the key light's shadow generators. */
  setupLighting(): void {
    const { scene, engine } = this.host
    if (!scene) return

    // Environment lighting. This is what detects the hardware tier and writes it to
    // `host.qualityTier`, so everything tier-dependent below reads the host AFTER this call
    // (it used to be destructured first, so boot always saw the field's MEDIUM default).
    this.setupEnvironmentLighting()

    const lightRig = new LightRig(scene, this.host.qualityTier, uniformBuffersPerStage(engine))
    this.host.lightRig = lightRig

    // Static (cabinet) and dynamic (balls, flippers, ...) shadows are two generators on two twins
    // of the key light; see shadow-rig.ts for why they cannot share the key light itself.
    const shadowRig = new ShadowRig(scene, lightRig.key, this.host.qualityTier)
    this.host.shadowRig = shadowRig
    this.host.shadowGenerator = shadowRig.staticGenerator
    this.host.dynamicShadowGenerator = shadowRig.dynamicGenerator
  }

  private setupEnvironmentLighting(): void {
    const { scene, engine } = this.host
    if (!scene) return
    const matLib = getMaterialLibrary(scene)
    this.detectedTier = detectQualityTier(engine)
    this.preset = SettingsManager.load().qualityPreset
    this.ceiling = this.ceilingFor(this.preset)
    this.host.qualityTier = this.ceiling.tier
    matLib.qualityTier = this.host.qualityTier
    matLib.loadEnvironmentTexture()
  }

  /** Create dark arcade room environment. */
  createRoomEnvironment(): void {
    const { scene } = this.host
    if (!scene) return

    // The frozen allowlist (see frozen-material-set.ts for what may never join it). Every member
    // below is an UNLIT room-decor material: `disableLighting` removes the light blocks from its
    // shader, so a new light or the glTF loader's maxSimultaneousLights raise cannot change its
    // defines; nothing outside this method references these materials by name or reference
    // (grep'd), the effects / quality sync never touch them, and none carries a plugin. The two
    // LIT materials here (arcadeFloorMat, arcadeWallMat) are deliberately NOT frozen: a frozen lit
    // material would ignore the lights the cabinet load and every ball add.
    const UNLIT_STATIC =
      'unlit room decor (disableLighting): no light blocks in its shader, never written after creation'
    const freezeUnlit = (mat: StandardMaterial): StandardMaterial => {
      this.frozenMaterialCandidates.push([mat, UNLIT_STATIC])
      return mat
    }
    // Static decor that shares a material becomes ONE mesh (one draw call). Only meshes with no
    // physics binding and no per-mesh animation are passed in; `disposeSource` is true so the
    // originals do not linger as invisible scene meshes. World transforms are baked in.
    const mergeDecor = (name: string, meshes: Mesh[]): void => {
      if (meshes.length < 2) return
      const merged = Mesh.MergeMeshes(meshes, true, false, undefined, false, false)
      if (merged) merged.name = name
    }

    const floor = MeshBuilder.CreateGround('arcadeFloor', { width: 120, height: 120 }, scene)
    floor.position.y = -5
    const floorMat = createStandardMaterial(scene, 'arcadeFloorMat')
    floorMat.diffuseColor = Color3.FromHexString('#08080c')
    floorMat.specularColor = Color3.FromHexString('#151520')
    floorMat.roughness = 0.9
    floor.material = floorMat

    const backWall = MeshBuilder.CreatePlane('arcadeBackWall', { width: 100, height: 50 }, scene)
    backWall.position.set(0, 12, 40)
    backWall.rotation.x = Math.PI
    const wallMat = createStandardMaterial(scene, 'arcadeWallMat')
    wallMat.diffuseColor = Color3.FromHexString('#050508')
    wallMat.roughness = 1.0
    backWall.material = wallMat

    // ========================================================================
    // NEXUS CASCADE — DRAMATIC ARCADE ENVIRONMENT
    // Makes the entire cabinet feel like it belongs in a legendary 2025 cyber-arcade.
    // All elements are pure emissive geometry — zero performance or physics cost.
    // Layered to interact gorgeously with ACES tonemap + heavy bloom.
    // ========================================================================

    // --------------------------------------------------------------------
    // MULTI-LAYER CABINET UNDERGLOW (the machine looks like it's hovering on pure neon)
    // --------------------------------------------------------------------
    // Deep base wash (cyan)
    const underBase = MeshBuilder.CreateBox('underBase', { width: 36, height: 0.18, depth: 49 }, scene)
    underBase.position.set(0.75, -5.05, 5)
    const ubMat = createStandardMaterial(scene, 'underBaseMat')
    ubMat.diffuseColor = Color3.Black()
    ubMat.emissiveColor = color(PALETTE.CYAN).scale(0.18)
    ubMat.disableLighting = true
    underBase.material = freezeUnlit(ubMat)

    // Hot inner core (magenta — gives the signature "premium machine" bloom kick)
    const underCore = MeshBuilder.CreateBox('underCore', { width: 26, height: 0.09, depth: 38 }, scene)
    underCore.position.set(0.75, -4.95, 5)
    const ucMat = createStandardMaterial(scene, 'underCoreMat')
    ucMat.diffuseColor = Color3.Black()
    ucMat.emissiveColor = color(PALETTE.MAGENTA).scale(0.55)
    ucMat.disableLighting = true
    ucMat.alpha = 0.9
    underCore.material = freezeUnlit(ucMat)

    // Gold edge "plasma" trim (very thin, high intensity)
    const underEdge = MeshBuilder.CreateBox('underEdge', { width: 38, height: 0.05, depth: 51 }, scene)
    underEdge.position.set(0.75, -4.88, 5)
    const ueMat = createStandardMaterial(scene, 'underEdgeMat')
    ueMat.diffuseColor = Color3.Black()
    ueMat.emissiveColor = color(PALETTE.GOLD).scale(0.75)
    ueMat.disableLighting = true
    underEdge.material = freezeUnlit(ueMat)

    // Side floor "spill" washes (classic arcade footlight feel)
    const leftSpill = MeshBuilder.CreateBox('spillL', { width: 1.6, height: 0.07, depth: 42 }, scene)
    leftSpill.position.set(-14.2, -4.55, 5)
    const spillLMat = createStandardMaterial(scene, 'spillLMat')
    spillLMat.diffuseColor = Color3.Black()
    spillLMat.emissiveColor = color(PALETTE.CYAN).scale(0.35)
    spillLMat.disableLighting = true
    leftSpill.material = freezeUnlit(spillLMat)

    const rightSpill = MeshBuilder.CreateBox('spillR', { width: 1.6, height: 0.07, depth: 42 }, scene)
    rightSpill.position.set(15.7, -4.55, 5)
    const spillRMat = createStandardMaterial(scene, 'spillRMat')
    spillRMat.diffuseColor = Color3.Black()
    spillRMat.emissiveColor = color(PALETTE.MAGENTA).scale(0.32)
    spillRMat.disableLighting = true
    rightSpill.material = freezeUnlit(spillRMat)

    // --------------------------------------------------------------------
    // VERTICAL ARCADE PILLARS (the cabinet is framed by the environment)
    // --------------------------------------------------------------------
    const pillarMat = createStandardMaterial(scene, 'arcadePillarMat')
    pillarMat.diffuseColor = Color3.Black()
    pillarMat.emissiveColor = color(PALETTE.CYAN).scale(0.65)
    pillarMat.disableLighting = true
    freezeUnlit(pillarMat)

    const pillarPositions = [
      new Vector3(-22, 4, -18), new Vector3(22, 4, -18),
      new Vector3(-22, 4, 28),  new Vector3(22, 4, 28),
      new Vector3(-22, 9, 8),   new Vector3(22, 9, 8)
    ]
    // One shared core material (the six were identical) so the cores merge as well as the pillars.
    const coreMat = createStandardMaterial(scene, 'pillarCoreMat')
    coreMat.emissiveColor = color(PALETTE.MAGENTA).scale(0.4)
    coreMat.disableLighting = true
    freezeUnlit(coreMat)

    const pillars: Mesh[] = []
    const cores: Mesh[] = []
    pillarPositions.forEach((pos, i) => {
      const p = MeshBuilder.CreateCylinder(`arcadePillar${i}`, { height: 18, diameter: 0.9, tessellation: 6 }, scene)
      p.position = pos
      p.material = pillarMat
      pillars.push(p)
      // Subtle inner core for extra bloom depth
      const core = MeshBuilder.CreateCylinder(`pillarCore${i}`, { height: 18.2, diameter: 0.35 }, scene)
      core.position = pos
      core.material = coreMat
      cores.push(core)
    })
    mergeDecor('arcadePillars', pillars)
    mergeDecor('arcadePillarCores', cores)

    // --------------------------------------------------------------------
    // CEILING NEON TUBES (classic dark arcade atmosphere)
    // --------------------------------------------------------------------
    const ceilingMat = createStandardMaterial(scene, 'ceilingNeonMat')
    ceilingMat.diffuseColor = Color3.Black()
    ceilingMat.emissiveColor = color(PALETTE.GOLD).scale(0.5)
    ceilingMat.disableLighting = true
    freezeUnlit(ceilingMat)

    // Either side of the table only: a middle tube crossed the playfield in the portrait view.
    const tubes: Mesh[] = [-14, 14].map((x, i) => {
      const tube = MeshBuilder.CreateCylinder(`ceilingTube${i}`, { height: 28, diameter: 0.22, tessellation: 5 }, scene)
      tube.rotation.x = Math.PI / 2
      tube.position.set(x, 17, 6)
      tube.material = ceilingMat
      return tube
    })
    mergeDecor('ceilingTubes', tubes)

    // --------------------------------------------------------------------
    // BACK WALL CYBER MOTIFS (the machine lives inside a living digital world)
    // --------------------------------------------------------------------
    // Large faint grid "window" behind the cabinet
    const gridPanel = MeshBuilder.CreatePlane('backGrid', { width: 42, height: 22 }, scene)
    gridPanel.position.set(0, 13, 39.4)
    gridPanel.rotation.x = Math.PI
    const gridMat = createStandardMaterial(scene, 'backGridMat')
    gridMat.diffuseColor = Color3.FromHexString('#0a0a18')
    gridMat.emissiveColor = color(PALETTE.PURPLE).scale(0.25)
    gridMat.disableLighting = true
    gridPanel.material = freezeUnlit(gridMat)

    // Vertical data "waterfall" lines on the back wall: alternating cyan / magenta, so two shared
    // materials (they were seven identical-per-colour ones) and two merged meshes.
    const dataFallMats = [PALETTE.MAGENTA, PALETTE.CYAN].map((hex, k) => {
      const mat = createStandardMaterial(scene, k === 0 ? 'dataFallMagentaMat' : 'dataFallCyanMat')
      mat.emissiveColor = color(hex).scale(0.55)
      mat.disableLighting = true
      return freezeUnlit(mat)
    })
    const dataFallLines: Mesh[][] = [[], []]
    for (let i = 0; i < 7; i++) {
      const line = MeshBuilder.CreateBox(`dataFall${i}`, { width: 0.18, height: 19, depth: 0.06 }, scene)
      line.position.set(-15 + i * 5.2, 11, 39.5)
      line.material = dataFallMats[i % 2]!
      dataFallLines[i % 2]!.push(line)
    }
    mergeDecor('dataFallMagenta', dataFallLines[0]!)
    mergeDecor('dataFallCyan', dataFallLines[1]!)

    // Signature "NEXUS" style back-wall logo accent (abstract geometric)
    const logo = MeshBuilder.CreateTorus('backLogo', { diameter: 7, thickness: 0.25, tessellation: 24 }, scene)
    logo.position.set(0, 18, 39.3)
    logo.rotation.x = Math.PI
    const logoMat = createStandardMaterial(scene, 'backLogoMat')
    logoMat.emissiveColor = color(PALETTE.GOLD).scale(0.85)
    logoMat.disableLighting = true
    logo.material = freezeUnlit(logoMat)

    console.log('[GameRenderer] Nexus Cascade arcade environment created — cabinet now feels legendary')
  }

  /** Setup ResizeObserver for canvas resize handling. */
  setupResizeObserver(): void {
    const canvas = this.host.engine.getRenderingCanvas()
    if (!canvas) return

    this._resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect
        // Guard: skip if size is zero or hasn't meaningfully changed (> 1px threshold).
        // engine.resize() writes canvas.width/height which can mutate CSS layout size on
        // canvases without explicit CSS dimensions, re-triggering this observer infinitely.
        if (
          width > 0 && height > 0 &&
          (Math.abs(width - this._lastResizeWidth) > 1 || Math.abs(height - this._lastResizeHeight) > 1)
        ) {
          this._lastResizeWidth = width
          this._lastResizeHeight = height
          this.host.engine.resize()
          console.log(`[GameRenderer] Canvas resized: ${Math.round(width)}x${Math.round(height)}`)
        }
      }
    })

    this._resizeObserver.observe(canvas)
    console.log('[GameRenderer] ResizeObserver initialized')
  }

  /**
   * The graphics governor (#671): the DPR-aware render scale capped per platform and tier, and the one
   * ladder that steps quality down on a slow device and back up. Call after `setupLighting()` (which
   * decides the ceiling). It is its own chunk; the boot-time scale (`applyHardwareScaling`) holds until
   * it lands. `onTierLowered` runs the first time the tier itself goes down.
   */
  setupGraphicsQuality(scheduler: Pick<FrameScheduler, 'register' | 'getTimings'>, onTierLowered?: () => void): void {
    if (this.qualityRequested) return
    this.qualityRequested = true
    console.log(formatGpuCapabilities(resolveGpuCapabilities(this.host.engine)))
    let told = false
    import('./graphics-quality')
      .then(({ GraphicsQuality }) => {
        if (this.host.signal.aborted) return
        const quality = new GraphicsQuality({
          engine: this.host.engine,
          signal: this.host.signal,
          scheduler,
          getCeiling: (): QualityCeiling => ({
            tier: this.ceiling.tier,
            heavyPasses: this.ceiling.heavyPasses && this.postProcess.canRunHeavyPasses(),
          }),
          draw: (level) => {
            this.draw(level)
            if (told || (level.tier as QualityTier) === this.ceiling.tier) return
            told = true
            onTierLowered?.()
          },
          isCompiling: () => this.postProcess.isBuilding(),
        })
        this.quality = quality
        quality.start()
        scheduler.register(quality.frameSystem, { signal: this.host.signal })
      })
      .catch((err: unknown) => console.warn('[GameRenderer] Graphics governor unavailable; keeping the boot scale', err))
  }

  /** What the governor is drawing and why: tier, scale, step, reason (debug HUD, e2e). */
  getGraphicsInfo(): GraphicsQualityInfo | null {
    return this.quality?.getInfo() ?? null
  }

  dispose(): void {
    this.frozenMaterialCandidates.length = 0

    this.postProcess.dispose()
    this.quality?.dispose()
    this.quality = null

    if (this._resizeObserver) {
      this._resizeObserver.disconnect()
      this._resizeObserver = null
    }

    this.host.shadowRig?.dispose()
    this.host.shadowRig = null
    this.host.shadowGenerator = null
    this.host.dynamicShadowGenerator = null
    this.host.lightRig?.dispose()
    this.host.lightRig = null
  }
}
