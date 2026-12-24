/**
 * What a display state shows: which layers are visible, which media they load, and the cabinet
 * lighting the state asks for.
 *
 * Split out of `display-core.ts`'s `setDisplayState`. `DisplaySystem` keeps the state machine (what
 * the current state is, and when it changes); this module turns one state's config into calls on the
 * layer modules.
 */

import { DisplayState, type StateMediaConfig } from './display-types'
import type { DisplayShaderLayer } from './display-shader'
import type { DisplayReelsLayer } from './display-reels'
import type { DisplayPhysicalLayer } from './display-physical'
import type { DisplayVideoLayer } from './display-video'
import type { DisplayImageLayer } from './display-image'

/** The layers a state's media config drives. */
export interface StateMediaLayers {
  shader: Pick<DisplayShaderLayer, 'setBackgroundVisible' | 'setShaderParams'>
  reels: Pick<DisplayReelsLayer, 'setVisible'>
  physical: Pick<DisplayPhysicalLayer, 'setVisible'>
  video: Pick<DisplayVideoLayer, 'loadVideo' | 'setVisible' | 'setStatusListener'>
  image: Pick<DisplayImageLayer, 'loadImage' | 'setVisible' | 'setStatusListener'>
}

/** Where one of a state's media sources stands: not configured, still loading, showing, or failed. */
export type MediaStatus = 'none' | 'pending' | 'ok' | 'failed'

/**
 * Whether the reels show: as the state configures, or always once it has no media left that could show. A source
 * still loading never forces them on, so they do not flash on state entry.
 */
export function reelsVisibleFor(showReels: boolean, clip: MediaStatus, poster: MediaStatus): boolean {
  const dead = (status: MediaStatus): boolean => status === 'none' || status === 'failed'
  return showReels || (dead(clip) && dead(poster))
}

/** Apply one state's visibility and media to the layer stack. */
export function applyStateMedia(layers: StateMediaLayers, media: StateMediaConfig): void {
  const { shader, reels, physical, video, image } = layers
  shader.setBackgroundVisible(media.showShaderBackground ?? true)
  physical.setVisible(media.showShaderBackground ?? true)

  if (media.shaderParams) {
    shader.setShaderParams(media.shaderParams)
  }

  // The character take is its own plane over this stack; it never takes the video / image slot.
  const videoUrl = media.videoPath || ''
  const imageUrl = media.imagePath || ''

  let clip: MediaStatus = videoUrl ? 'pending' : 'none'
  let poster: MediaStatus = imageUrl ? 'pending' : 'none'
  const reelsWanted = (): boolean => reelsVisibleFor(media.showReels ?? true, clip, poster)
  let reelsVisible = reelsWanted()
  reels.setVisible(reelsVisible)
  // Only a changed decision reaches the reels: a late callback must not undo a forced or benchmark spin that showed them.
  const syncReels = (): void => {
    const visible = reelsWanted()
    if (visible === reelsVisible) return
    reelsVisible = visible
    reels.setVisible(visible)
  }

  // With both, the image is the clip's poster: shown while the clip loads and if it fails, hidden while it plays
  // (it sits in front of the video plane and would otherwise cover it).
  // Both listeners are set on every state change and before the loads, so media still loading for the previous state
  // cannot speak for this one and a load that fails at once is heard.
  video.setStatusListener(
    videoUrl
      ? (playing) => {
          clip = playing ? 'ok' : 'failed'
          if (imageUrl) image.setVisible(!playing)
          syncReels()
        }
      : undefined
  )
  image.setStatusListener(
    imageUrl
      ? (loaded) => {
          poster = loaded ? 'ok' : 'failed'
          syncReels()
        }
      : undefined
  )
  if (videoUrl) {
    video.loadVideo(videoUrl)
    video.setVisible(true)
  } else {
    video.setVisible(false)
  }

  if (imageUrl) {
    image.loadImage(imageUrl, media.opacity ?? 1.0)
    image.setVisible(true)
  } else {
    image.setVisible(false)
  }

  if (!videoUrl && !imageUrl) {
    shader.setBackgroundVisible(true)
  }
}

export function lightingModeForState(state: DisplayState): 'normal' | 'reach' | 'fever' | 'hit' {
  switch (state) {
    case DisplayState.REACH:
    case DisplayState.PORTAL_OPEN:
    case DisplayState.ESCAPE:
      return 'reach'
    case DisplayState.FEVER:
    case DisplayState.JACKPOT:
      return 'fever'
    default:
      return 'normal'
  }
}
