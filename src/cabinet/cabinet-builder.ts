/**
 * Cabinet Builder - Main orchestrator for modular cabinet system
 *
 * This module delegates to preset-specific files:
 * - cabinet-classic.ts: Traditional wooden cabinet
 * - cabinet-neo.ts: Sleek black metal with neon
 * - cabinet-vertical.ts: Tall narrow cabinet
 * - cabinet-wide.ts: Extra wide deluxe cabinet
 *
 * Classic may load from glTF (see cabinet-gltf-loader.ts) with procedural fallback.
 */

import type { AssetContainer } from '@babylonjs/core/assetContainer'
import { PointLight } from '@babylonjs/core/Lights/pointLight'
import { SpotLight } from '@babylonjs/core/Lights/spotLight'
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial'
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial'
import { Color3 } from '@babylonjs/core/Maths/math.color'
import { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh'
import { Mesh } from '@babylonjs/core/Meshes/mesh'
import { TransformNode } from '@babylonjs/core/Meshes/transformNode'
import { Scene } from '@babylonjs/core/scene'
import { getMaterialLibrary } from '../materials'
import { PALETTE, color, QualityTier } from '../game-elements/visual-language'
import type { TableMapType } from '../config/table-maps'
import { TABLE_MAPS } from '../config/table-maps'
import type { CabinetType, CabinetPreset } from './cabinet-types'
import { CLASSIC_CONFIG, NEO_CONFIG, VERTICAL_CONFIG, WIDE_CONFIG } from './cabinet-presets'
import { headMountPosition, presetHeadFace, type CabinetHeadFace } from './cabinet-head-mount'
import { DEFAULT_DISPLAY_CONFIG } from '../display/display-types'
import { setPlayfieldPanWidth } from '../audio/voice-hit'
import type { StaticSceneGate } from '../core/static-scene-gate'
import {
  loadCabinetGltfForPreset,
  assertCabinetAlignment,
  type CabinetLoadProgress,
} from './cabinet-gltf-loader'

// Re-export types for backward compatibility
export type { CabinetType, CabinetPreset } from './cabinet-types'

// All cabinet presets in one place for easy access
export const CABINET_PRESETS: Record<CabinetType, CabinetPreset> = {
  classic: CLASSIC_CONFIG,
  neo: NEO_CONFIG,
  vertical: VERTICAL_CONFIG,
  wide: WIDE_CONFIG,
}

type ProceduralCabinetBuilder = (scene: Scene, materials: ReturnType<typeof getMaterialLibrary>) => Mesh[]

// Builder functions registry. Each preset's procedural builder is its own
// chunk, fetched the first time that preset is built: only one cabinet is
// ever on screen, so the other three never need to ride the entry bundle.
const CABINET_BUILDERS: Record<CabinetType, () => Promise<ProceduralCabinetBuilder>> = {
  classic: () => import('./cabinet-classic').then((m) => m.createClassicCabinet),
  neo: () => import('./cabinet-neo').then((m) => m.createNeoCabinet),
  vertical: () => import('./cabinet-vertical').then((m) => m.createVerticalCabinet),
  wide: () => import('./cabinet-wide').then((m) => m.createWideCabinet),
}

// Singleton instance
let cabinetBuilderInstance: CabinetBuilder | null = null

/**
 * Get the singleton CabinetBuilder instance
 */
export function getCabinetBuilder(scene?: Scene): CabinetBuilder {
  if (!cabinetBuilderInstance && scene) {
    cabinetBuilderInstance = new CabinetBuilder(scene)
  }
  return cabinetBuilderInstance!
}

/**
 * Reset and dispose the CabinetBuilder singleton
 */
export function resetCabinetBuilder(): void {
  cabinetBuilderInstance?.dispose()
  cabinetBuilderInstance = null
}

export interface LoadCabinetOptions {
  qualityTier?: QualityTier
  onProgress?: CabinetLoadProgress
}

/**
 * Main CabinetBuilder class
 * Manages cabinet lifecycle, preset switching, and theme updates
 */
export class CabinetBuilder {
  private scene: Scene
  private cabinetMeshes: Mesh[] = []
  /** Neck, screen bezel and (glTF shells without one) the head: ours, whichever path built the shell. */
  private headMeshes: Mesh[] = []
  /**
   * What the backbox display is parented to. It outlives the cabinet meshes: disposing a mesh disposes
   * its children, so a display parented to the head mesh would go with the first preset switch.
   */
  private readonly displayMount: TransformNode
  private neonMeshes: Mesh[] = []
  private decorationMeshes: Mesh[] = []
  private interiorLights: (PointLight | SpotLight)[] = []
  private marqueeAccentLights: PointLight[] = []
  private currentNeonColor: string = PALETTE.CYAN
  private currentPreset: CabinetPreset = CLASSIC_CONFIG
  private gltfContainer: AssetContainer | null = null
  private loadInFlight = false
  private disposed = false
  private staticSceneGate: Pick<StaticSceneGate, 'hold'> | null = null
  private qualityTier: QualityTier = QualityTier.HIGH

  constructor(scene: Scene) {
    this.scene = scene
    this.displayMount = new TransformNode('cabinetDisplayMount', scene)
    this.placeDisplayMount(presetHeadFace(this.currentPreset))
  }

  /** The node on the cabinet head that carries the backbox display; it moves with every preset. */
  getDisplayMount(): TransformNode {
    return this.displayMount
  }

  setQualityTier(tier: QualityTier): void {
    this.qualityTier = tier
  }

  setStaticSceneGate(gate: Pick<StaticSceneGate, 'hold'> | null): void {
    this.staticSceneGate = gate
  }

  getQualityTier(): QualityTier {
    return this.qualityTier
  }

  isLoadInFlight(): boolean {
    return this.loadInFlight
  }

  /**
   * Load a cabinet preset and rebuild the entire cabinet.
   * Playfield position remains constant.
   * Tries glTF when preset.gltf is set; falls back to procedural builders.
   */
  async loadCabinetPreset(type: CabinetType, options: LoadCabinetOptions = {}): Promise<void> {
    if (this.loadInFlight) {
      console.warn(`[Cabinet] Ignoring re-entrant load for ${type}`)
      return
    }

    const preset = CABINET_PRESETS[type]
    if (!preset) {
      console.warn(`[Cabinet] Unknown preset: ${type}`)
      return
    }

    if (options.qualityTier !== undefined) {
      this.qualityTier = options.qualityTier
    }

    this.loadInFlight = true
    // Thawed from the dispose of the old cabinet until the new one (and the light clamp that
    // follows a glTF load) has settled: a load rewrites materials and the mesh set.
    const releaseGate = this.staticSceneGate?.hold('cabinet:load', { materials: true, shadows: true })
    try {
      // Resolve the procedural builder chunk first: it is the primary path
      // or the glTF fallback, and a failed fetch must leave the cabinet
      // that is on screen untouched.
      let builder: ProceduralCabinetBuilder
      try {
        builder = await CABINET_BUILDERS[type]()
      } catch (err) {
        console.warn(`[Cabinet] Builder chunk failed to load for ${preset.name}; keeping current cabinet:`, err)
        return
      }

      this.currentPreset = preset
      setPlayfieldPanWidth(preset.playfieldWidth)
      this.disposeMeshesAndLights()

      if (preset.gltf) {
        try {
          await this.buildCabinetFromGltf(preset, options.onProgress)
          await this.buildHead(preset)
          console.log(`[Cabinet] Loaded glTF preset: ${preset.name}`)
          return
        } catch (err) {
          console.warn(`[Cabinet] glTF load failed for ${preset.name}, using procedural fallback:`, err)
          this.disposeGltfContainer()
        }
      }

      this.buildCabinetProcedural(builder)
      await this.buildHead(preset)
      console.log(`[Cabinet] Loaded procedural preset: ${preset.name}`)
    } finally {
      this.loadInFlight = false
      releaseGate?.()
    }
  }

  /**
   * Cycle to the next cabinet preset.
   * Returns the new preset type.
   */
  async cycleCabinetPreset(options: LoadCabinetOptions = {}): Promise<CabinetType> {
    if (this.loadInFlight) {
      // A load (possibly awaiting a builder chunk) is still in progress;
      // report what is actually on screen rather than an unloaded preset.
      console.warn('[Cabinet] Ignoring re-entrant cycle while a preset load is in flight')
      return this.currentPreset.type
    }
    const types: CabinetType[] = ['classic', 'neo', 'vertical', 'wide']
    const currentIndex = types.indexOf(this.currentPreset.type)
    const nextIndex = (currentIndex + 1) % types.length
    const nextType = types[nextIndex]! // modulo keeps nextIndex inside `types`

    await this.loadCabinetPreset(nextType, options)
    return nextType
  }

  /**
   * Get the current preset type.
   */
  getCurrentPreset(): CabinetType {
    return this.currentPreset.type
  }

  /**
   * Get all available presets.
   */
  getAvailablePresets(): { type: CabinetType; name: string; description: string }[] {
    return Object.values(CABINET_PRESETS).map(p => ({
      type: p.type,
      name: p.name,
      description: p.description,
    }))
  }

  getCabinetMeshes(): Mesh[] {
    return this.cabinetMeshes
  }

  private async buildCabinetFromGltf(
    preset: CabinetPreset,
    onProgress?: CabinetLoadProgress,
  ): Promise<void> {
    if (!preset.gltf) {
      throw new Error('No gltf config')
    }

    const result = await loadCabinetGltfForPreset(
      this.scene,
      preset.gltf,
      this.qualityTier,
      { onProgress },
    )
    this.gltfContainer = result.container

    const meshes = result.meshes.filter(
      (m): m is Mesh => m instanceof Mesh && m.name !== '__root__',
    )
    // Include transform-root children that are Mesh; keep AbstractMesh parents out of material loops
    for (const m of meshes) {
      m.isPickable = false
    }

    this.cabinetMeshes = meshes
    this.partitionMeshes(meshes)
    assertCabinetAlignment(result.meshes, preset)
    this.buildInteriorLighting(preset)

    console.log(
      `[Cabinet] Built ${preset.name} from glTF (${result.lod}: ${result.url}, ${meshes.length} meshes)`,
    )
  }

  /**
   * Build the complete cabinet using the current preset (procedural).
   */
  private buildCabinetProcedural(builder: ProceduralCabinetBuilder): void {
    const preset = this.currentPreset
    const matLib = getMaterialLibrary(this.scene)

    const newMeshes = builder(this.scene, matLib)
    this.cabinetMeshes = newMeshes
    this.partitionMeshes(newMeshes)
    this.buildInteriorLighting(preset)

    console.log(`[Cabinet] Built ${preset.name} cabinet (procedural)`)
  }

  private placeDisplayMount(face: CabinetHeadFace): void {
    const { x, y, z } = headMountPosition(face, DEFAULT_DISPLAY_CONFIG.height)
    this.displayMount.position.set(x, y, z)
  }

  /**
   * Seat the display on the head of the shell that was just built. A shell with its own
   * `cabinetBackbox` mesh (every procedural one, or an authored glTF) keeps it; otherwise the head is built.
   */
  private async buildHead(preset: CabinetPreset): Promise<void> {
    const authored = this.gltfContainer ? this.cabinetMeshes.find((m) => m.name === 'cabinetBackbox') : undefined
    let face = presetHeadFace(preset)
    if (authored) {
      authored.computeWorldMatrix(true)
      const { minimumWorld: min, maximumWorld: max } = authored.getBoundingInfo().boundingBox
      face = { bottomY: min.y, topY: max.y, frontZ: min.z }
    }
    this.placeDisplayMount(face)

    let parts: typeof import('./cabinet-head')
    try {
      parts = await import('./cabinet-head')
    } catch (err) {
      console.warn('[Cabinet] Head chunk failed to load; the display has no housing:', err)
      return
    }
    if (this.disposed) return
    const materials = getMaterialLibrary(this.scene)
    if (!authored) {
      if (this.gltfContainer) this.headMeshes.push(...parts.createCabinetHead(this.scene, materials, preset))
      this.headMeshes.push(parts.createHeadNeck(this.scene, materials, preset))
    }
    this.headMeshes.push(
      ...parts.createScreenBezel(this.scene, materials, face, this.displayMount.position, DEFAULT_DISPLAY_CONFIG),
    )
    this.neonMeshes.push(...this.headMeshes.filter((m) => m.name.includes('Neon')))
  }

  private partitionMeshes(meshes: AbstractMesh[]): void {
    this.neonMeshes = meshes.filter(
      (m): m is Mesh =>
        m instanceof Mesh &&
        (m.name.includes('Neon') || m.name.includes('Glow') || m.name.includes('LightBar')),
    )

    this.decorationMeshes = meshes.filter(
      (m): m is Mesh =>
        m instanceof Mesh &&
        (m.name.includes('Detail') ||
          m.name.includes('Plate') ||
          m.name.includes('Grille') ||
          m.name.includes('Circuit') ||
          m.name.includes('Inset') ||
          m.name.includes('Accent')),
    )
  }

  /**
   * Build interior lighting for the cabinet
   */
  private buildInteriorLighting(preset: CabinetPreset): void {
    const points = preset.lightPoints
    const glowColor = color(this.currentNeonColor)

    const interiorGlow = new PointLight('cabinetInteriorGlow', points.interior, this.scene)
    interiorGlow.intensity = 0.6
    interiorGlow.diffuse = glowColor
    interiorGlow.range = 25
    this.interiorLights.push(interiorGlow)

    const marqueeSpot = new SpotLight(
      'cabinetMarqueeSpot',
      points.marqueeSpot.pos,
      points.marqueeSpot.target,
      Math.PI / 3,
      2,
      this.scene,
    )
    marqueeSpot.intensity = 0.8
    marqueeSpot.diffuse = new Color3(1, 1, 0.95)
    this.interiorLights.push(marqueeSpot)

    const leftAccent = new PointLight('cabinetLeftAccent', points.leftAccent, this.scene)
    leftAccent.intensity = 0.4
    leftAccent.diffuse = glowColor
    leftAccent.range = 12
    this.interiorLights.push(leftAccent)

    const rightAccent = new PointLight('cabinetRightAccent', points.rightAccent, this.scene)
    rightAccent.intensity = 0.4
    rightAccent.diffuse = glowColor
    rightAccent.range = 12
    this.interiorLights.push(rightAccent)

    if (points.underGlow) {
      const underGlow = new PointLight('cabinetUnderGlow', points.underGlow, this.scene)
      underGlow.intensity = 0.5
      underGlow.diffuse = glowColor
      underGlow.range = 15
      this.interiorLights.push(underGlow)
    }
  }

  /**
   * Update neon trim and interior lights from explicit theme colors (adventure tracks).
   */
  setThemeFromColors(primaryHex: string, accentHex?: string): void {
    const accent = accentHex ?? primaryHex
    this.currentNeonColor = primaryHex
    const matLib = getMaterialLibrary(this.scene)
    const newNeonMat = matLib.getCabinetNeonMaterial(primaryHex)
    const accentColor = color(accent)
    const primaryColor = color(primaryHex)

    for (const mesh of this.neonMeshes) {
      mesh.material = newNeonMat
    }

    for (const mesh of this.decorationMeshes) {
      if (mesh.name.includes('LightBar')) {
        mesh.material = newNeonMat
      } else if (mesh.name.includes('Circuit')) {
        const circuitMat = mesh.material as StandardMaterial
        if (circuitMat?.emissiveColor) {
          circuitMat.emissiveColor = accentColor.scale(0.18)
        }
      } else if (mesh.name.includes('SidePlate')) {
        const plateMat = mesh.material as PBRMaterial
        if (plateMat?.emissiveColor) {
          plateMat.emissiveColor = primaryColor.scale(0.15)
        }
      }
    }

    for (const light of this.interiorLights) {
      if (light.name === 'cabinetMarqueeSpot') continue
      light.diffuse = light.name.includes('Accent') ? accentColor : primaryColor
    }
  }

  /**
   * Update the neon trim and interior lights to match a new LCD table map.
   */
  setThemeFromMap(mapName: TableMapType): void {
    const map = TABLE_MAPS[mapName]
    if (!map) return

    this.currentNeonColor = map.baseColor
    const matLib = getMaterialLibrary(this.scene)
    const newNeonMat = matLib.getCabinetNeonMaterial(this.currentNeonColor)

    for (const mesh of this.neonMeshes) {
      mesh.material = newNeonMat
    }

    for (const mesh of this.decorationMeshes) {
      if (mesh.name.includes('LightBar')) {
        mesh.material = newNeonMat
      } else if (mesh.name.includes('Circuit')) {
        const circuitMat = mesh.material as StandardMaterial
        if (circuitMat && circuitMat.emissiveColor) {
          circuitMat.emissiveColor = color(this.currentNeonColor).scale(0.15)
        }
      }
    }

    const glowColor = color(this.currentNeonColor)

    for (const mesh of this.decorationMeshes) {
      if (mesh.name.includes('SidePlate')) {
        const plateMat = mesh.material as PBRMaterial
        if (plateMat && plateMat.emissiveColor) {
          plateMat.emissiveColor = glowColor.scale(0.15)
        }
      }
    }

    for (const light of this.interiorLights) {
      if (light.name === 'cabinetMarqueeSpot') continue
      light.diffuse = glowColor
    }

    console.log(`[Cabinet] Theme updated for ${this.currentPreset.name}: ${mapName}`)
  }

  private disposeGltfContainer(): void {
    if (this.gltfContainer) {
      this.gltfContainer.removeAllFromScene()
      this.gltfContainer.dispose()
      this.gltfContainer = null
    }
  }

  private disposeMeshesAndLights(): void {
    const hadGltf = this.gltfContainer !== null
    this.disposeGltfContainer()

    // Procedural meshes are not owned by an AssetContainer
    if (!hadGltf && this.cabinetMeshes.length > 0) {
      const library = getMaterialLibrary(this.scene)
      for (const mesh of this.cabinetMeshes) {
        if (mesh.isDisposed()) continue
        // Library materials are cached: disposing one leaves the next build of this preset undrawn.
        // The head wears the border glow's clone, which `BackboxBorderGlow` disposes.
        const shared = mesh.name === 'cabinetBackbox' || library.owns(mesh.material)
        mesh.dispose(false, !shared)
      }
    }
    // Their materials are the library's, shared with the next preset.
    for (const mesh of this.headMeshes) mesh.dispose()
    this.headMeshes = []
    this.cabinetMeshes = []
    this.neonMeshes = []
    this.decorationMeshes = []

    for (const light of this.interiorLights) {
      light.dispose()
    }
    this.interiorLights = []

    for (const light of this.marqueeAccentLights) {
      light.dispose()
    }
    this.marqueeAccentLights = []
  }

  /**
   * Clean up all cabinet meshes and lights.
   */
  dispose(): void {
    this.disposed = true
    this.disposeMeshesAndLights()
    // Not recursive: the display disposes its own nodes.
    this.displayMount.dispose(true)
  }
}
