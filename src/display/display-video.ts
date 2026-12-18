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
  /** What the owner asked for; the mesh is shown only while a clip's texture also exists (no material = Babylon's default white plane). */
  private requestedVisible = true
  private statusListener: ((playing: boolean) => void) | undefined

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
   *
   * The listener (`setStatusListener`) hears `true` when a clip is actually playing and `false` when it failed to load
   * or timed out, so a caller can show a poster until `true` and again on `false`. It is not told about a clip that
   * has since been replaced, and it persists across clips (story clips, which pass nothing, report to the state's poster).
   */
  loadVideo(url: string): void {
    // NULL FIX: Clean up any existing video first
    this.disposeVideo()

    try {
      const element = document.createElement('video')
      this.videoElement = element
      element.src = url
      this.videoElement.loop = true
      this.videoElement.muted = true
      this.videoElement.playsInline = true
      this.videoElement.crossOrigin = 'anonymous'
      this.videoElement.preload = 'auto'
      this.videoElement.style.display = 'none'
      document.body.appendChild(this.videoElement)

      // Event handlers
      element.onloadeddata = () => {
        if (this.videoElement !== element) return
        this.loaded = true
        this.videoTexture = new VideoTexture(
          'displayVideo',
          element,
          this.scene,
          true,
          true,
          Texture.TRILINEAR_SAMPLINGMODE,
          // autoPlay: false makes Babylon play muted and pause on the first `playing` event, which races our own play().
          { autoPlay: true, autoUpdateTexture: true }
        )
        element.play().catch(() => {
          console.warn('[DisplayVideo] Autoplay blocked')
        })

        if (this.mesh) {
          const mat = createStandardMaterial(this.scene, 'videoMat')
          mat.diffuseTexture = this.videoTexture
          mat.emissiveColor = Color3.White()
          mat.disableLighting = true
          this.mesh.material = mat
        }
        this.syncMeshVisibility()
      }

      element.onplaying = () => {
        if (this.videoElement === element) this.statusListener?.(true)
      }

      // Only the clip that is current may fail itself: a replaced clip's late `error` (empty src) or timer must not
      // dispose its replacement. A failure frees the clip but keeps the mesh, so the next state can still load one.
      element.onerror = () => {
        if (this.videoElement !== element) return
        console.warn('[DisplayVideo] Failed to load:', url)
        this.disposeVideo()
        this.statusListener?.(false)
      }

      // Timeout fallback, tied to this element.
      // eslint-disable-next-line no-restricted-syntax -- guarded by `this.videoElement === element`, which disposeVideo() clears
      setTimeout(() => {
        if (!this.loaded && this.videoElement === element) {
          console.warn('[DisplayVideo] Load timeout')
          this.disposeVideo()
          this.statusListener?.(false)
        }
      }, 5000)
    } catch (err) {
      console.warn('[DisplayVideo] Error creating video:', err)
      this.disposeVideo()
      this.statusListener?.(false)
    }
  }

  /** Who hears whether the current clip plays. A state with no clip must clear it, or a late failure of its predecessor speaks for it. */
  setStatusListener(listener: ((playing: boolean) => void) | undefined): void {
    this.statusListener = listener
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
    this.requestedVisible = visible
    this.syncMeshVisibility()
  }

  private syncMeshVisibility(): void {
    if (this.mesh) {
      this.mesh.isVisible = this.requestedVisible && this.videoTexture !== null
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
        // The empty-src load() below fires an `error` on this element about a second later.
        this.videoElement.onerror = null
        this.videoElement.onloadeddata = null
        this.videoElement.onplaying = null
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
      this.syncMeshVisibility()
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
