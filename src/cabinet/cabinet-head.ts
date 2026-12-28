/**
 * Cabinet head parts shared by every preset: the housing that ties the backbox screen to the head,
 * and a whole head for glTF shells that ship without one (the placeholder shells are a body only).
 *
 * Loaded on demand with the cabinet (see `CabinetBuilder`), so it stays out of the entry chunk.
 */

import type { Material } from '@babylonjs/core/Materials/material'
import type { Mesh } from '@babylonjs/core/Meshes/mesh'
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder'
import type { Scene } from '@babylonjs/core/scene'
import type { getMaterialLibrary } from '../materials'
import type { CabinetPreset } from './cabinet-types'
import {
  BEZEL_THICKNESS,
  SCREEN_RIM,
  marqueeHeight,
  type CabinetHeadFace,
  type HeadMountPosition,
} from './cabinet-head-mount'

type Materials = ReturnType<typeof getMaterialLibrary>

/** The bezel ends this far in front of the display root, just ahead of the glass and its border. */
const BEZEL_FRONT = 0.95

function box(
  scene: Scene,
  name: string,
  size: { width: number; height: number; depth: number },
  at: [x: number, y: number, z: number],
  material: Material,
): Mesh {
  const mesh = MeshBuilder.CreateBox(name, size, scene)
  mesh.position.set(...at)
  mesh.material = material
  mesh.isPickable = false
  return mesh
}

function bodyMaterial(materials: Materials, preset: CabinetPreset): Material {
  switch (preset.bodyMaterial) {
    case 'wood':
      return materials.getCabinetWoodMaterial()
    case 'matte_black':
      return materials.getMatteBlackMaterial()
    case 'carbon_fiber':
      return materials.getCarbonFiberMaterial()
    case 'metal':
      return materials.getCabinetMetalTrimMaterial()
  }
}

/** Head box, marquee and marquee neon with the dimensions the procedural builders use. */
export function createCabinetHead(scene: Scene, materials: Materials, preset: CabinetPreset): Mesh[] {
  const body = bodyMaterial(materials, preset)
  const width = preset.width + 2
  const { sideHeight, backboxHeight, backboxDepth, backboxZ } = preset
  const slab = marqueeHeight(preset)
  const frontZ = backboxZ - backboxDepth
  return [
    box(
      scene,
      'cabinetBackbox',
      { width, height: backboxHeight, depth: backboxDepth },
      [0, sideHeight + backboxHeight / 2 - 1, backboxZ - backboxDepth / 2],
      body,
    ),
    box(scene, 'cabinetMarquee', { width, height: slab, depth: 2 }, [0, sideHeight + backboxHeight - slab / 2, frontZ - 1], body),
    box(
      scene,
      'cabinetNeonHead',
      { width: width - 2, height: 0.3, depth: 0.3 },
      [0, sideHeight + backboxHeight - slab / 2, frontZ - 2.1],
      materials.getCabinetNeonMaterial(),
    ),
  ]
}

/** The neck closes the 1-unit gap between the side panels and the head, so the head is seated. */
export function createHeadNeck(scene: Scene, materials: Materials, preset: CabinetPreset): Mesh {
  return box(
    scene,
    'cabinetHeadNeck',
    { width: preset.width + 2, height: 1, depth: preset.backboxDepth },
    [0, preset.sideHeight - 1.5, preset.backboxZ - preset.backboxDepth / 2],
    bodyMaterial(materials, preset),
  )
}

/** Four sides running from the head's face to just past the glass: a housing, not a floating plane. */
export function createScreenBezel(
  scene: Scene,
  materials: Materials,
  face: CabinetHeadFace,
  mount: HeadMountPosition,
  screen: { width: number; height: number },
): Mesh[] {
  const frontZ = mount.z - BEZEL_FRONT
  const depth = face.frontZ - frontZ
  const z = frontZ + depth / 2
  const halfW = screen.width / 2 + SCREEN_RIM + BEZEL_THICKNESS / 2
  const halfH = screen.height / 2 + SCREEN_RIM + BEZEL_THICKNESS / 2
  const horizontal = { width: halfW * 2 + BEZEL_THICKNESS, height: BEZEL_THICKNESS, depth }
  const vertical = { width: BEZEL_THICKNESS, height: halfH * 2 - BEZEL_THICKNESS, depth }
  const material = materials.getCabinetInteriorMaterial()
  return [
    box(scene, 'cabinetScreenBezelTop', horizontal, [mount.x, mount.y + halfH, z], material),
    box(scene, 'cabinetScreenBezelBottom', horizontal, [mount.x, mount.y - halfH, z], material),
    box(scene, 'cabinetScreenBezelLeft', vertical, [mount.x - halfW, mount.y, z], material),
    box(scene, 'cabinetScreenBezelRight', vertical, [mount.x + halfW, mount.y, z], material),
  ]
}
