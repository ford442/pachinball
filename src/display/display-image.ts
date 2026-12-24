/**
 * Display Image Layer
 *
 * Handles static image display on the backbox.
 */

import { createStandardMaterial } from '../materials/material-basic'
import type { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial'
import { Texture } from '@babylonjs/core/Materials/Textures/texture'
import { Color3 } from '@babylonjs/core/Maths/math.color'
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder'
import type { Mesh } from '@babylonjs/core/Meshes/mesh'
import type { TransformNode } from '@babylonjs/core/Meshes/transformNode'
import type { Scene } from '@babylonjs/core/scene'
import type { DisplayConfig } from './display-types'
import { DISPLAY_LAYER_Z } from './display-layer-depth'

export class DisplayImageLayer {
  private scene: Scene
  private mesh: Mesh | null = null
  private material: StandardMaterial | null = null
  private texture: Texture | null = null
  /** What the owner asked for; the mesh is shown only while the current image has not failed (Babylon paints a failed texture as a checkerboard). */
  private requestedVisible = true
  private failed = false
  /** Bumped by every load and by dispose, so a replaced or disposed texture's late callback is dropped. */
  private loadGeneration = 0
  private statusListener: ((loaded: boolean) => void) | undefined

  constructor(
    scene: Scene,
     
    _config: DisplayConfig
  ) {
    this.scene = scene
  }

  createLayer(parent: TransformNode, config: DisplayConfig): void {
    this.mesh = MeshBuilder.CreatePlane(
      'displayImage',
      { width: config.width ?? 20, height: config.height ?? 12 },
      this.scene
    )
    this.mesh.parent = parent
    this.mesh.rotation.y = Math.PI
    this.mesh.position.z = DISPLAY_LAYER_Z.MAIN_IMAGE
  }

  updateParallax(time: number): void {
    if (this.mesh) {
      // Period 2.0 s, amplitude 0.05, phase π
      this.mesh.position.z = DISPLAY_LAYER_Z.MAIN_IMAGE + Math.sin(time * (2 * Math.PI / 2.0) + Math.PI) * 0.05
    }
  }

  /**
   * Load an image from URL. The listener (`setStatusListener`) hears `true` when it has loaded and `false` when it
   * failed; never for an image that has since been replaced or disposed. A failed image hides the mesh until the next load.
   */
  loadImage(path: string, opacity?: number): void {
    const generation = ++this.loadGeneration
    this.failed = false
    this.syncMeshVisibility()

    // Clean up existing resources first
    if (this.texture) {
      this.texture.dispose()
      this.texture = null
    }
    if (this.material) {
      this.material.dispose()
      this.material = null
    }

    const settle = (loaded: boolean): void => {
      if (generation !== this.loadGeneration) return
      this.failed = !loaded
      this.syncMeshVisibility()
      this.statusListener?.(loaded)
    }
    this.texture = new Texture(path, this.scene, {
      onLoad: () => settle(true),
      onError: () => {
        if (generation === this.loadGeneration) console.warn('[DisplayImage] Failed to load:', path)
        settle(false)
      },
    })

    const mat = createStandardMaterial(this.scene, 'imageMat')
    mat.diffuseTexture = this.texture
    mat.alpha = opacity ?? 1.0

    // Unlit (disableLighting): the texture reaches the screen only through the emissive colour, so it is white for
    // every blend mode. Left black, a `normal` image rendered black and veiled whatever was behind it.
    mat.emissiveColor = Color3.White()

    mat.disableLighting = true

    this.material = mat

    if (this.mesh) {
      this.mesh.material = mat
    }
  }

  /** Who hears whether the current image loaded. Set it before `loadImage`; a state with no image clears it. */
  setStatusListener(listener: ((loaded: boolean) => void) | undefined): void {
    this.statusListener = listener
  }

  setOpacity(opacity: number): void {
    if (this.material) {
      this.material.alpha = opacity
    }
  }

  setVisible(visible: boolean): void {
    this.requestedVisible = visible
    this.syncMeshVisibility()
  }

  private syncMeshVisibility(): void {
    if (this.mesh) {
      this.mesh.isVisible = this.requestedVisible && !this.failed
    }
  }

  /** The layer's meshes, for its task in the backbox Frame Graph. */
  getMeshes(): Mesh[] {
    return this.mesh ? [this.mesh] : []
  }

  dispose(): void {
    this.loadGeneration++
    try {
      this.texture?.dispose()
      this.material?.dispose()
      this.mesh?.dispose()
    } catch (err) {
      console.warn('[DisplayImage] Error during cleanup:', err)
    } finally {
      this.texture = null
      this.material = null
      this.mesh = null
    }
  }
}
