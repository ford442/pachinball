/**
 * The backbox video layer (DisplayVideoLayer) and how a state's poster follows it.
 *
 *  - A replaced clip's late `error` / timer never disposes its replacement.
 *  - A failed or timed-out clip frees the clip but keeps the mesh, so the next state can load one.
 *  - `onStatus(true)` when the clip plays, `onStatus(false)` when it fails; never for a replaced clip.
 *  - VideoTexture autoPlay is on (Babylon's autoPlay:false primes with play + pause and races our play()).
 *  - applyStateMedia shows the image as the poster until the clip plays, and again if it fails.
 *  - The image material is white-emissive for every blend mode (unlit: black emissive hid the poster).
 *
 * Babylon is mocked at the module boundary.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const hoisted = vi.hoisted(() => {
  const videoTextureOptions: unknown[] = []
  const textures: { disposed: boolean }[] = []
  const emissive = { white: { white: true } }
  class VideoTex {
    disposed = false
    constructor(_n: unknown, _v: unknown, _s: unknown, _a: unknown, _b: unknown, _c: unknown, options: unknown) {
      videoTextureOptions.push(options)
      textures.push(this)
    }
    dispose() {
      this.disposed = true
    }
  }
  class Tex {
    static TRILINEAR_SAMPLINGMODE = 3
    dispose = vi.fn()
  }
  const mkMesh = () => ({
    parent: null as unknown,
    position: { x: 0, y: 0, z: 0 },
    rotation: { y: 0 },
    material: null as null | { dispose: () => void },
    isVisible: true,
    dispose: vi.fn(),
  })
  const createStandardMaterial = vi.fn(() => ({
    alpha: 1,
    diffuseTexture: null as unknown,
    emissiveColor: null as unknown,
    disableLighting: false,
    dispose: vi.fn(),
  }))
  return { VideoTex, Tex, mkMesh, createStandardMaterial, videoTextureOptions, textures, emissive }
})

vi.mock('../src/materials/material-basic', () => ({ createStandardMaterial: hoisted.createStandardMaterial }))
// vitest.config.ts aliases every `@babylonjs/core/*` path to one module, so one mock covers them all.
vi.mock('@babylonjs/core', () => ({
  Texture: hoisted.Tex,
  VideoTexture: hoisted.VideoTex,
  Color3: { White: () => hoisted.emissive.white },
  MeshBuilder: { CreatePlane: vi.fn(() => hoisted.mkMesh()) },
  TransformNode: class {},
}))

import { DisplayVideoLayer } from '../src/display/display-video'
import { DisplayImageLayer } from '../src/display/display-image'
import { applyStateMedia, type StateMediaLayers } from '../src/display/display-state-presentation'
import type { DisplayConfig } from '../src/display/display-types'

class FakeVideo {
  src = ''
  loop = false
  muted = false
  playsInline = false
  crossOrigin = ''
  preload = ''
  style = { display: '' }
  onloadeddata: (() => void) | null = null
  onerror: (() => void) | null = null
  onplaying: (() => void) | null = null
  play = vi.fn(() => Promise.resolve())
  pause = vi.fn()
  load = vi.fn()
  remove = vi.fn()
}

const videos: FakeVideo[] = []
const scene = {} as never
const config = { width: 20, height: 12 } as DisplayConfig

function makeLayer(): DisplayVideoLayer {
  const layer = new DisplayVideoLayer(scene, config)
  layer.createLayer({} as never, config)
  return layer
}

beforeEach(() => {
  vi.useFakeTimers()
  videos.length = 0
  hoisted.videoTextureOptions.length = 0
  hoisted.textures.length = 0
  hoisted.createStandardMaterial.mockClear()
  vi.stubGlobal('document', {
    createElement: vi.fn(() => {
      const v = new FakeVideo()
      videos.push(v)
      return v
    }),
    body: { appendChild: vi.fn() },
  })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('DisplayVideoLayer', () => {
  it('creates the texture with autoPlay on and plays the element', () => {
    const layer = makeLayer()
    layer.loadVideo('a.mp4')
    videos[0]!.onloadeddata?.()
    expect(layer.isLoaded()).toBe(true)
    expect(hoisted.videoTextureOptions[0]).toMatchObject({ autoPlay: true })
    expect(videos[0]!.play).toHaveBeenCalled()
  })

  it('reports playing for the current clip', () => {
    const layer = makeLayer()
    const onStatus = vi.fn()
    layer.loadVideo('a.mp4', onStatus)
    videos[0]!.onloadeddata?.()
    videos[0]!.onplaying?.()
    expect(onStatus).toHaveBeenCalledExactlyOnceWith(true)
  })

  it('a replaced clip never disposes or reports on its replacement', () => {
    const layer = makeLayer()
    const first = vi.fn()
    const second = vi.fn()
    layer.loadVideo('a.mp4', first)
    layer.loadVideo('b.mp4', second)
    const [a, b] = videos as [FakeVideo, FakeVideo]
    // disposeVideo cleared the old element's handlers, and even a captured one is ignored.
    expect(a.onerror).toBeNull()
    b.onloadeddata?.()
    a.onerror?.()
    vi.advanceTimersByTime(6000) // the first request's 5 s timer
    expect(layer.isLoaded()).toBe(true)
    expect(hoisted.textures[0]!.disposed).toBe(false)
    expect(first).not.toHaveBeenCalled()
    expect(second).not.toHaveBeenCalled()
    expect(console.warn).not.toHaveBeenCalled()
  })

  it('a failed load frees the clip, keeps the mesh and reports false once', () => {
    const layer = makeLayer()
    const onStatus = vi.fn()
    layer.loadVideo('a.mp4', onStatus)
    videos[0]!.onerror?.()
    expect(onStatus).toHaveBeenCalledExactlyOnceWith(false)
    expect(layer.getMeshes()).toHaveLength(1)
    expect(layer.getMeshes()[0]!.dispose).not.toHaveBeenCalled()
    vi.advanceTimersByTime(6000)
    expect(onStatus).toHaveBeenCalledTimes(1)

    // The next state can still load a clip onto the same mesh.
    layer.loadVideo('b.mp4')
    videos[1]!.onloadeddata?.()
    expect(layer.isLoaded()).toBe(true)
    expect(layer.getMeshes()[0]!.material).not.toBeNull()
  })

  it('a clip that never loads times out after 5 s and reports false', () => {
    const layer = makeLayer()
    const onStatus = vi.fn()
    layer.loadVideo('a.mp4', onStatus)
    vi.advanceTimersByTime(4999)
    expect(onStatus).not.toHaveBeenCalled()
    vi.advanceTimersByTime(2)
    expect(onStatus).toHaveBeenCalledExactlyOnceWith(false)
    expect(layer.isLoaded()).toBe(false)
  })

  it('a clip that loaded is not timed out', () => {
    const layer = makeLayer()
    const onStatus = vi.fn()
    layer.loadVideo('a.mp4', onStatus)
    videos[0]!.onloadeddata?.()
    vi.advanceTimersByTime(6000)
    expect(onStatus).not.toHaveBeenCalled()
    expect(layer.isLoaded()).toBe(true)
  })
})

describe('DisplayImageLayer', () => {
  it('is white-emissive and unlit, whatever the blend', () => {
    const layer = new DisplayImageLayer(scene, config)
    layer.createLayer({} as never, config)
    layer.loadImage('poster.png', 0.87)
    const mat = hoisted.createStandardMaterial.mock.results[0]!.value as { emissiveColor: unknown; disableLighting: boolean; alpha: number }
    expect(mat.emissiveColor).toBe(hoisted.emissive.white)
    expect(mat.disableLighting).toBe(true)
    expect(mat.alpha).toBe(0.87)
  })
})

describe('applyStateMedia poster', () => {
  function layers() {
    const loadVideo = vi.fn()
    const videoVisible = vi.fn()
    const imageVisible = vi.fn()
    const l: StateMediaLayers = {
      shader: { setBackgroundVisible: vi.fn(), setShaderParams: vi.fn() },
      reels: { setVisible: vi.fn() },
      physical: { setVisible: vi.fn() },
      video: { loadVideo, setVisible: videoVisible },
      image: { loadImage: vi.fn(), setVisible: imageVisible },
    }
    return { l, loadVideo, imageVisible }
  }

  it('shows the poster until the clip plays, hides it while it plays, shows it again on failure', () => {
    const { l, loadVideo, imageVisible } = layers()
    applyStateMedia(l, { videoPath: 'attract.mp4', imagePath: 'attract.png' })
    expect(imageVisible).toHaveBeenLastCalledWith(true)
    const onStatus = loadVideo.mock.calls[0]![1] as (playing: boolean) => void
    onStatus(true)
    expect(imageVisible).toHaveBeenLastCalledWith(false)
    onStatus(false)
    expect(imageVisible).toHaveBeenLastCalledWith(true)
  })

  it('passes no callback when there is no poster', () => {
    const { l, loadVideo } = layers()
    applyStateMedia(l, { videoPath: 'attract.mp4' })
    expect(loadVideo).toHaveBeenCalledWith('attract.mp4', undefined)
  })
})
