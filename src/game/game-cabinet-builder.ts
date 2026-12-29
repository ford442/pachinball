/**
 * Game Cabinet Builder — Cabinet geometry, decorative elements, cabinet themes.
 */

import { Animation } from '@babylonjs/core/Animations/animation'
import { GlowLayer } from '@babylonjs/core/Layers/glowLayer'
import type { PointLight } from '@babylonjs/core/Lights/pointLight'
import type { ShadowRig } from './shadow-rig'
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial'
import { createStandardMaterial } from '../materials/material-basic'
import { DynamicTexture } from '@babylonjs/core/Materials/Textures/dynamicTexture'
import { Color3 } from '@babylonjs/core/Maths/math.color'
import { Mesh } from '@babylonjs/core/Meshes/mesh'
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder'
import { Scene } from '@babylonjs/core/scene'
import {
  PALETTE,
  QualityTier,
} from '../game-elements'
import { getMaterialLibrary } from '../materials'
import type { GameObjects } from '../objects'
import type { EffectsSystem } from '../effects'
import type { TableMapManager } from './game-maps'
import { TABLE_MAPS } from '../config/table-maps'

export interface CabinetBuilderHost {
  readonly scene: Scene | null
  readonly qualityTier: QualityTier
  shadowRig: ShadowRig | null
  gameObjects: GameObjects | null
  mapManager: TableMapManager | null
  cabinetNeonLights: PointLight[]
  effects: EffectsSystem | null
}

export class GameCabinetBuilder {
  private readonly host: CabinetBuilderHost
  /** Meshes the last createEnhancedCabinet() put in the mirror's render list. */

  constructor(host: CabinetBuilderHost) {
    this.host = host
  }

  // ============================================================================
  // ENHANCED CABINET
  // ============================================================================

  createEnhancedCabinet(): void {
    const { scene } = this.host
    if (!scene) return
    const matLib = getMaterialLibrary(scene)
    const cabinetY = -2.5

    const cabinetMat = matLib.getCabinetMaterial()
    const sidePanelMat = matLib.getSidePanelMaterial()
    const chromeMat = matLib.getChromeMaterial()
    const accentMat = matLib.getNeonBumperMaterial('#00d9ff')

    // Main cabinet body
    const cab = MeshBuilder.CreateBox('cabinet', { width: 27, height: 4, depth: 38 }, scene)
    cab.position.set(0.75, cabinetY - 0.5, 5)
    cab.material = cabinetMat

    // Cabinet feet
    const createFoot = (x: number, z: number) => {
      const foot = MeshBuilder.CreateBox(`foot_${x}_${z}`, { width: 3, height: 1.5, depth: 3 }, scene)
      foot.position.set(x, cabinetY - 3.2, z)
      foot.material = chromeMat
      return foot
    }
    createFoot(-10, -10)
    createFoot(11, -10)
    createFoot(-10, 18)
    createFoot(11, 18)

    // Outer side panels
    const leftPanel = MeshBuilder.CreateBox('leftPanel', { width: 1.5, height: 5, depth: 40 }, scene)
    leftPanel.position.set(-13, cabinetY + 0.5, 5)
    leftPanel.material = sidePanelMat

    const rightPanel = MeshBuilder.CreateBox('rightPanel', { width: 1.5, height: 5, depth: 40 }, scene)
    rightPanel.position.set(14, cabinetY + 0.5, 5)
    rightPanel.material = sidePanelMat

    // Inner trim strips
    const leftTrim = MeshBuilder.CreateBox('leftTrim', { width: 0.3, height: 4.5, depth: 38 }, scene)
    leftTrim.position.set(-12.1, cabinetY + 0.5, 5)
    leftTrim.material = chromeMat

    const rightTrim = MeshBuilder.CreateBox('rightTrim', { width: 0.3, height: 4.5, depth: 38 }, scene)
    rightTrim.position.set(13.1, cabinetY + 0.5, 5)
    rightTrim.material = chromeMat

    // LED accent strips
    const leftLED = MeshBuilder.CreateBox('leftLED', { width: 0.2, height: 0.1, depth: 36 }, scene)
    leftLED.position.set(-13, cabinetY + 3, 5)
    leftLED.material = accentMat

    const rightLED = MeshBuilder.CreateBox('rightLED', { width: 0.2, height: 0.1, depth: 36 }, scene)
    rightLED.position.set(14, cabinetY + 3, 5)
    rightLED.material = accentMat

    // Side panel emissive inlays
    const createSideInlay = (xPos: number, rotY: number, name: string) => {
      const inlay = MeshBuilder.CreatePlane(name, { width: 38, height: 4.5 }, scene)
      inlay.position.set(xPos, cabinetY + 0.5, 5)
      inlay.rotation.y = rotY

      const inlayMat = createStandardMaterial(scene, `${name}Mat`)
      inlayMat.backFaceCulling = false

      if (this.host.qualityTier === QualityTier.HIGH) {
        const tex = new DynamicTexture(`${name}Tex`, { width: 64, height: 256 }, scene, false)
        const ctx = tex.getContext() as CanvasRenderingContext2D
        const grad = ctx.createLinearGradient(0, 256, 0, 0)
        grad.addColorStop(0, '#1a0044')
        grad.addColorStop(1, '#00aaff')
        ctx.fillStyle = grad
        ctx.fillRect(0, 0, 64, 256)
        tex.update()
        inlayMat.emissiveTexture = tex
        inlayMat.emissiveColor = Color3.White()
        inlayMat.alpha = 0.6
        inlayMat.disableLighting = true
      } else {
        inlayMat.emissiveColor = new Color3(0.05, 0.1, 0.3)
        inlayMat.alpha = 0.6
        inlayMat.disableLighting = true
      }

      inlay.material = inlayMat
      return inlay
    }
    createSideInlay(-12.24, Math.PI / 2, 'leftInlay')
    createSideInlay(13.24, -Math.PI / 2, 'rightInlay')

    // Front apron
    const apron = MeshBuilder.CreateBox('apron', { width: 24, height: 2, depth: 3 }, scene)
    apron.position.set(0.75, cabinetY + 0.5, -14)
    apron.material = sidePanelMat

    const apronTrim = MeshBuilder.CreateBox('apronTrim', { width: 23, height: 0.2, depth: 0.3 }, scene)
    apronTrim.position.set(0.75, cabinetY + 1.6, -12.6)
    apronTrim.material = accentMat

    // Front bezel
    const bezelMat = createStandardMaterial(scene, 'bezelMat')
    bezelMat.diffuseColor = Color3.Black()
    bezelMat.emissiveColor = new Color3(0.6, 0, 0.4) // magenta ambient

    const bezel = MeshBuilder.CreateBox('bezel', { width: 26, height: 0.8, depth: 1.2 }, scene)
    bezel.position.set(0.75, cabinetY + 2.2, -12.8)
    bezel.material = bezelMat

    const glassEdge = MeshBuilder.CreateBox('glassEdge', { width: 25, height: 0.05, depth: 0.8 }, scene)
    glassEdge.position.set(0.75, cabinetY + 2.6, -12.8)
    glassEdge.material = chromeMat

    // Back wall
    const backWall = MeshBuilder.CreateBox('backWall', { width: 27, height: 6, depth: 2 }, scene)
    backWall.position.set(0.75, cabinetY + 1, 22)
    backWall.material = cabinetMat

    // Hinges
    const leftHinge = MeshBuilder.CreateBox('leftHinge', { width: 1, height: 3, depth: 1 }, scene)
    leftHinge.position.set(-11, cabinetY + 2, 21.5)
    leftHinge.material = chromeMat

    const rightHinge = MeshBuilder.CreateBox('rightHinge', { width: 1, height: 3, depth: 1 }, scene)
    rightHinge.position.set(12.5, cabinetY + 2, 21.5)
    rightHinge.material = chromeMat

    // Plunger lane siding
    const plungerWall = MeshBuilder.CreateBox('plungerWall', { width: 2, height: 3, depth: 25 }, scene)
    plungerWall.position.set(12, cabinetY + 0.5, -2)
    plungerWall.material = sidePanelMat

    const plungerTrim = MeshBuilder.CreateBox('plungerTrim', { width: 1.5, height: 0.2, depth: 24 }, scene)
    plungerTrim.position.set(12, cabinetY + 2, -2)
    plungerTrim.material = chromeMat

    // Shadow casters: the cabinet never moves, so it goes in the static map.
    for (const mesh of [cab, leftPanel, rightPanel, leftTrim, rightTrim, apron, bezel, backWall, plungerWall]) {
      this.host.shadowRig?.addStaticCaster(mesh)
    }
  }

  // ============================================================================
  // DECORATIVE GEOMETRY
  // ============================================================================

  createBumperNeonRings(): void {
    const { scene, gameObjects, qualityTier } = this.host
    if (!scene || !gameObjects) return

    const bumperVisuals = gameObjects.getBumperVisuals()
    if (!bumperVisuals.length) return

    let glowLayer = scene.getGlowLayerByName('glow')
    if (!glowLayer && qualityTier === QualityTier.HIGH) {
      glowLayer = new GlowLayer('glow', scene)
      glowLayer.intensity = 0.4
    }

    bumperVisuals.forEach((vis, i) => {
      const bbox = vis.mesh.getBoundingInfo().boundingBox
      const radiusXZ = bbox.extendSize.x
      const radiusY = bbox.extendSize.y

      const ring = MeshBuilder.CreateTorus(
        `bumperNeon_${i}`,
        { diameter: radiusXZ * 2 + 0.08, thickness: 0.02, tessellation: 32 },
        scene
      )
      ring.position.set(vis.mesh.position.x, vis.mesh.position.y + radiusY, vis.mesh.position.z)
      ring.rotation.x = Math.PI / 2

      const mat = createStandardMaterial(scene, `bumperNeonMat_${i}`)
      const baseColor = Color3.FromHexString(vis.color || '#00d9ff')
      mat.emissiveColor = baseColor
      mat.disableLighting = true
      mat.backFaceCulling = false
      ring.material = mat

      if (qualityTier === QualityTier.HIGH) {
        const anim = new Animation(
          `bumperNeonPulse_${i}`,
          'material.emissiveColor',
          60,
          Animation.ANIMATIONTYPE_COLOR3,
          Animation.ANIMATIONLOOPMODE_CYCLE
        )
        const keys = [
          { frame: 0, value: baseColor.scale(0.6) },
          { frame: 36, value: baseColor.scale(1.0) },
          { frame: 72, value: baseColor.scale(0.6) },
        ]
        anim.setKeys(keys)
        ring.animations = [anim]
        scene.beginAnimation(ring, 0, 72, true)
        glowLayer?.addIncludedOnlyMesh(ring)
      } else {
        mat.emissiveColor = baseColor.scale(0.7)
      }
    })
  }

  createDecorativeGuidePins(): void {
    const { scene } = this.host
    if (!scene) return

    const pinPositions: [number, number, number][] = [
      [-2, 0.04, -2], [2, 0.04, -2], [-5, 0.04, 0], [5, 0.04, 0],
      [-1, 0.04, 2], [1, 0.04, 2], [-3, 0.04, -5], [3, 0.04, -5],
      [0, 0.04, -4], [-4, 0.04, 3], [4, 0.04, 3], [0, 0.04, 0],
    ]

    const pinMeshes: Mesh[] = []
    for (const [x, y, z] of pinPositions) {
      const pin = MeshBuilder.CreateSphere(`guidePin_${pinMeshes.length}`, { diameter: 0.08, segments: 8 }, scene)
      pin.position.set(x, y, z)
      pinMeshes.push(pin)
    }

    if (pinMeshes.length === 0) return
    const mergedPin = Mesh.MergeMeshes(pinMeshes, true, true, undefined, false, true)
    if (!mergedPin) return
    mergedPin.name = 'guidePinsMerged'

    const mat = new PBRMaterial('guidePinMat', scene)
    mat.albedoColor = Color3.FromHexString('#222222')
    mat.metallic = 1.0
    mat.roughness = 0.15
    mat.environmentIntensity = 1.0

    if (this.host.qualityTier === QualityTier.HIGH) {
      mat.clearCoat.isEnabled = true
      mat.clearCoat.intensity = 1.0
      mat.clearCoat.roughness = 0.05
    }

    mergedPin.material = mat
  }

  // ============================================================================
  // CABINET THEMES
  // ============================================================================

  updateCabinetLightingForMap(): void {
    const { mapManager, cabinetNeonLights, effects } = this.host
    const config = TABLE_MAPS[mapManager?.getCurrentMap() || 'neon-helix']
    if (!config || cabinetNeonLights.length === 0) return

    const baseColor = Color3.FromHexString(config.baseColor)
    const accentColor = Color3.FromHexString(config.accentColor)

    if (cabinetNeonLights[0]) cabinetNeonLights[0].diffuse = baseColor
    if (cabinetNeonLights[1]) cabinetNeonLights[1].diffuse = accentColor
    if (cabinetNeonLights[2]) cabinetNeonLights[2].diffuse = Color3.Lerp(baseColor, accentColor, 0.5)
    if (cabinetNeonLights[3]) cabinetNeonLights[3].diffuse = baseColor

    effects?.setCabinetColor(config.baseColor)
  }

  applyCampaignCabinetTheme(themeId: string): void {
    const { cabinetNeonLights } = this.host
    if (cabinetNeonLights.length === 0) return

    let left = Color3.FromHexString(PALETTE.CYAN)
    let right = Color3.FromHexString(PALETTE.MAGENTA)
    let back = Color3.FromHexString(PALETTE.PURPLE)
    let under = Color3.FromHexString(PALETTE.CYAN)

    if (themeId === 'cabinet-theme-violet') {
      left = Color3.FromHexString(PALETTE.PURPLE)
      right = Color3.FromHexString(PALETTE.MAGENTA)
      back = Color3.FromHexString(PALETTE.CYAN)
      under = Color3.FromHexString(PALETTE.PURPLE)
    } else if (themeId === 'cabinet-theme-solar') {
      left = Color3.FromHexString(PALETTE.GOLD)
      right = Color3.FromHexString(PALETTE.ALERT)
      back = Color3.FromHexString(PALETTE.MAGENTA)
      under = Color3.FromHexString(PALETTE.GOLD)
    }

    if (cabinetNeonLights[0]) cabinetNeonLights[0].diffuse = left
    if (cabinetNeonLights[1]) cabinetNeonLights[1].diffuse = right
    if (cabinetNeonLights[2]) cabinetNeonLights[2].diffuse = back
    if (cabinetNeonLights[3]) cabinetNeonLights[3].diffuse = under
  }
}
