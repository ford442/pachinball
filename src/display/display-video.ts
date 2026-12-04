/**
 * Display Video Layer
 *
 * Handles video playback with NULL FIX for safe disposal.
 * Extracted from display.ts for modularity.
 */

import { createStandardMaterial } from '../materials/material-basic'
import type { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial'
import { Texture } from '@babylonjs/core/Materials/Textures/texture'
import { VideoTexture } from '@babylonjs/core/Materials/Textures/videoTexture'
// Side-effect imports: `VideoTexture` calls `engine.updateVideoTexture` every frame, which these install on
// ThinEngine (WebGL2) and WebGPUEngine. Without them a playing backbox clip threw
// "updateVideoTexture is not a function" each frame, which the bundled-art fix (#577) exposed.
import '@babylonjs/core/Engines/Extensions/engine.videoTexture'
import '@babylonjs/core/Engines/WebGPU/Extensions/engine.videoTexture'
import { Color3 } from '@babylonjs/core/Maths/math.color'
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder'
import { TransformNode } from '@babylonjs/core/Meshes/transformNode'
import type { Mesh } from '@babylonjs/core/Meshes/mesh'
import type { Scene } from '@babylonjs/core/scene'
import { DisplayState, type DisplayConfig } from './display-types'
import { DISPLAY_LAYER_Z } from './display-layer-depth'

export class DisplayVideoLayer {
  private scene: Scene
  private videoTexture: VideoTexture | null = null
  private videoElement: HTMLVideoElement | null = null
  private loaded = false
  private mesh: Mesh | null = null

  constructor(
    scene: Scene,
     
    _config: DisplayConfig
  ) {
    this.scene = scene
  }

  createLayer(parent: TransformNode, config: DisplayConfig): void {
    this.mesh = MeshBuilder.CreatePlane(
      'displayVideo',
      { width: config.width ?? 20, height: config.height ?? 12 },
      this.scene
    )
    this.mesh.parent = parent
    this.mesh.rotation.y = Math.PI
    this.mesh.position.z = DISPLAY_LAYER_Z.MAIN_VIDEO
  }

  /**
   * Load a video from URL
   * NULL FIX: Properly handles cleanup before loading new video
   */
  loadVideo(url: string): void {
    // NULL FIX: Clean up any existing video first
    this.disposeVideo()

    try {
      this.videoElement = document.createElement('video')
      this.videoElement.src = url
      this.videoElement.loop = true
      this.videoElement.muted = true
      this.videoElement.playsInline = true
      this.videoElement.crossOrigin = 'anonymous'
      this.videoElement.preload = 'auto'
      this.videoElement.style.display = 'none'
      document.body.appendChild(this.videoElement)

      // Event handlers
      this.videoElement.onloadeddata = () => {
        this.loaded = true
        this.videoTexture = new VideoTexture(
          'displayVideo',
          this.videoElement!,
          this.scene,
          true,
          true,
          Texture.TRILINEAR_SAMPLINGMODE,
          { autoPlay: false, autoUpdateTexture: true }
        )
        this.videoElement?.play().catch(() => {
          console.warn('[DisplayVideo] Autoplay blocked')
        })

        if (this.mesh) {
          const mat = createStandardMaterial(this.scene, 'videoMat')
          mat.diffuseTexture = this.videoTexture
          mat.emissiveColor = Color3.White()
          mat.disableLighting = true
          this.mesh.material = mat
        }
      }

      this.videoElement.onerror = () => {
        console.warn('[DisplayVideo] Failed to load:', url)
        this.dispose()
      }

      // Timeout fallback. A late fire after dispose() is a no-op: dispose() nulls videoElement.
      // eslint-disable-next-line no-restricted-syntax -- guarded by `this.videoElement`, which dispose() clears
      setTimeout(() => {
        if (!this.loaded && this.videoElement) {
          console.warn('[DisplayVideo] Load timeout')
          this.dispose()
        }
      }, 5000)
    } catch (err) {
      console.warn('[DisplayVideo] Error creating video:', err)
      this.dispose()
    }
  }

  updateParallax(time: number): void {
    if (this.mesh) {
      // Period 3.0 s, amplitude 0.04, phase 3π/4
      this.mesh.position.z = DISPLAY_LAYER_Z.MAIN_VIDEO + Math.sin(time * (2 * Math.PI / 3.0) + (3 * Math.PI) / 4) * 0.04
    }
  }

  update(): void {
    // Video updates automatically via VideoTexture
  }

  onStateChange(
     
    _state: DisplayState
  ): void {
    // Pause/play based on state if needed
  }

  isLoaded(): boolean {
    return this.loaded
  }

  getVideoTexture(): VideoTexture | null {
    return this.videoTexture
  }

  setVisible(visible: boolean): void {
    if (this.mesh) {
      this.mesh.isVisible = visible
    }
  }

  setOpacity(opacity: number): void {
    if (this.mesh?.material) {
      (this.mesh.material as StandardMaterial).alpha = opacity
    }
  }

  /**
   * NULL FIX - Safe disposal of video resources only
   * Preserves the display mesh for layer reuse
   */
  private disposeVideo(): void {
    try {
      if (this.videoElement) {
        this.videoElement.pause?.()
        this.videoElement.src = ''
        this.videoElement.load?.()
        try {
          this.videoElement.remove?.()
        } catch {
          // Ignore removal errors
        }
      }
      this.videoTexture?.dispose()
      // Clear mesh material so it doesn't reference disposed texture
      if (this.mesh) {
        this.mesh.material = null
      }
    } catch (err) {
      console.warn('[DisplayVideo] Error during video cleanup:', err)
    } finally {
      this.videoTexture = null
      this.videoElement = null
      this.loaded = false
    }
  }

  /**
   * NULL FIX - Safe disposal with proper null checks
   * Prevents errors during cleanup by checking element existence
   */
  /** The layer's meshes, for its task in the backbox Frame Graph. */
  getMeshes(): Mesh[] {
    return this.mesh ? [this.mesh] : []
  }

  dispose(): void {
    this.disposeVideo()
    try {
      if (this.mesh) {
        this.mesh.material?.dispose()
        this.mesh.dispose()
      }
    } catch (err) {
      console.warn('[DisplayVideo] Error during cleanup:', err)
    } finally {
      this.mesh = null
    }
  }
}
