/**
 * Adventure track-switch orchestration tests.
 *
 * Verifies that a portal jump from track A -> B:
 *  (a) invokes teardown then build in order,
 *  (b) calls onTrackStart once,
 *  (c) calls UI reset() once,
 *  (d) leaves no orphaned bodies in the mock physics world.
 */

import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest'

// ─── Mock BabylonJS before importing adventure-mode ───────────────────────────

const hoisted = vi.hoisted(() => {
  const mockMeshDispose = vi.fn()
  const mockMatDispose = vi.fn()

  const MockVector3Impl = vi.fn(function (this: unknown, x = 0, y = 0, z = 0) {
    const self = this as Record<string, unknown>
    self.x = x
    self.y = y
    self.z = z
    self.clone = () => new (MockVector3Impl as unknown as new (x: number, y: number, z: number) => unknown)(x, y, z)
    self.add = vi.fn((other: { x: number; y: number; z: number }) =>
      new (MockVector3Impl as unknown as new (x: number, y: number, z: number) => unknown)(x + other.x, y + other.y, z + other.z)
    )
    self.scale = vi.fn((s: number) =>
      new (MockVector3Impl as unknown as new (x: number, y: number, z: number) => unknown)(x * s, y * s, z * s)
    )
    self.copyFrom = vi.fn()
    return self
  })
  ;(MockVector3Impl as unknown as { Zero: () => unknown }).Zero = vi.fn(function () {
    return new (MockVector3Impl as unknown as new (x: number, y: number, z: number) => unknown)(0, 0, 0)
  })

  const MockQuaternion = vi.fn(function (this: unknown, x = 0, y = 0, z = 0, w = 1) {
    const self = this as Record<string, unknown>
    self.x = x
    self.y = y
    self.z = z
    self.w = w
    return self
  })
  ;(MockQuaternion as unknown as { FromEulerAngles: (...args: number[]) => unknown }).FromEulerAngles = vi.fn(function (x = 0, y = 0, z = 0) {
    return { x, y, z, w: 1 }
  })

  const MockArcRotateCamera = vi.fn(function (this: unknown) {
    const self = this as Record<string, unknown>
    self.alpha = 0
    self.beta = 0
    self.radius = 10
    self.fov = 0.8
    self.lowerRadiusLimit = 5
    self.upperRadiusLimit = 50
    self.lowerBetaLimit = 0.1
    self.upperBetaLimit = Math.PI / 2
    self.lockedTarget = null
    self.attachControl = vi.fn()
    self.dispose = vi.fn()
    return self
  })

  return { mockMeshDispose, mockMatDispose, MockVector3Impl, MockQuaternion, MockArcRotateCamera }
})

vi.mock('@babylonjs/core', () => ({
  ArcRotateCamera: hoisted.MockArcRotateCamera,
  Vector3: hoisted.MockVector3Impl,
  Mesh: vi.fn(),
  MeshBuilder: {
    CreateBox: vi.fn().mockReturnValue({
      name: 'box', dispose: hoisted.mockMeshDispose, position: { copyFrom: vi.fn() }, rotation: {}, material: null, parent: null, getChildMeshes: vi.fn().mockReturnValue([]),
    }),
    CreateCylinder: vi.fn().mockReturnValue({
      name: 'cylinder', dispose: hoisted.mockMeshDispose, position: { copyFrom: vi.fn() }, rotation: {}, material: null,
    }),
    CreateTorus: vi.fn().mockReturnValue({
      name: 'torus', dispose: hoisted.mockMeshDispose, position: { copyFrom: vi.fn() }, rotation: {}, material: null,
    }),
    CreateDisc: vi.fn().mockReturnValue({
      name: 'disc', dispose: hoisted.mockMeshDispose, position: { copyFrom: vi.fn() }, rotation: {}, material: null,
    }),
  },
  Quaternion: hoisted.MockQuaternion,
  Scalar: { Clamp: vi.fn((v: number, min: number, max: number) => Math.max(min, Math.min(max, v))) },
  StandardMaterial: vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    this.dispose = hoisted.mockMatDispose
    this.emissiveColor = { scaleToRef: vi.fn() }
    this.diffuseColor = null
    this.alpha = 1
    return this
  }),
  PBRMaterial: vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    this.dispose = hoisted.mockMatDispose
    this.emissiveColor = { scaleToRef: vi.fn() }
    this.albedoColor = null
    this.alpha = 1
    this.clearCoat = { isEnabled: false, intensity: 0, roughness: 0 }
    return this
  }),
  Color3: Object.assign(vi.fn(function (this: Record<string, number>, r = 0, g = 0, b = 0) {
    const self = this as unknown as Record<string, unknown>
    self.r = r
    self.g = g
    self.b = b
    self.scale = vi.fn().mockReturnValue(self)
    self.scaleToRef = vi.fn()
  }), {
    FromHexString: vi.fn(() => ({ scaleToRef: vi.fn(), scale: vi.fn().mockReturnThis(), r: 0, g: 0, b: 0 })),
    Black: vi.fn(() => ({ r: 0, g: 0, b: 0 })),
    Red: vi.fn(() => ({ r: 1, g: 0, b: 0 })),
    Green: vi.fn(() => ({ r: 0, g: 1, b: 0 })),
    Blue: vi.fn(() => ({ r: 0, g: 0, b: 1 })),
    White: vi.fn(() => ({ r: 1, g: 1, b: 1, scale: vi.fn().mockReturnThis(), scaleToRef: vi.fn() })),
  }),
  Effect: { ShadersStore: {} },
  MaterialPluginBase: vi.fn(),
  Scene: vi.fn(),
}))

// ─── Import adventure systems after mocks are declared ────────────────────────

import { AdventureMode, AdventureTrackType } from '../src/adventure/adventure-mode'
import { GameSlotAdventure } from '../src/game/game-slot-adventure'
import { COLLISION_GROUP_PRESETS } from '../src/game-elements/physics'

/** Fully chainable RigidBodyDesc stub — every builder method returns `this`. */
function mockBodyDesc() {
  const desc = {
    setTranslation: vi.fn(() => desc),
    setRotation: vi.fn(() => desc),
  }
  return desc
}

/** Fully chainable ColliderDesc stub, shared by cuboid / cylinder / ball. */
function mockColliderDesc() {
  const desc = {
    setFriction: vi.fn(() => desc),
    setRestitution: vi.fn(() => desc),
    setCollisionGroups: vi.fn(() => desc),
    setSensor: vi.fn(() => desc),
    setActiveEvents: vi.fn(() => desc),
    setDensity: vi.fn(() => desc),
    setTranslation: vi.fn(() => desc),
    setRotation: vi.fn(() => desc),
  }
  return desc
}

describe('AdventureMode.switchToTrack', () => {
  let mockScene: unknown
  let mockWorld: {
    getRigidBody: Mock
    removeRigidBody: Mock
    createRigidBody: Mock
    createCollider: Mock
    intersectionPair: Mock
  }
  let mockRapier: unknown
  let nextHandle: number
  let activeBodies: Map<number, unknown>

  beforeEach(() => {
    vi.clearAllMocks()
    hoisted.mockMeshDispose.mockClear()
    hoisted.mockMatDispose.mockClear()

    mockScene = {
      getEngine: () => ({ getRenderingCanvas: () => ({ addEventListener: vi.fn() }) }),
      activeCamera: null,
      activeCameras: [],
    }

    activeBodies = new Map()
    nextHandle = 1

    mockWorld = {
      getRigidBody: vi.fn((handle: number) => activeBodies.get(handle) ?? null),
      removeRigidBody: vi.fn((body: { handle: number }) => {
        activeBodies.delete(body.handle)
      }),
      createRigidBody: vi.fn(() => {
        const body = {
          handle: nextHandle++,
          setLinvel: vi.fn(),
          setAngvel: vi.fn(),
          setTranslation: vi.fn(),
          collider: vi.fn(() => null),
        }
        activeBodies.set(body.handle, body)
        return body
      }),
      createCollider: vi.fn(),
      intersectionPair: vi.fn(() => false),
    }

    mockRapier = {
      RigidBodyDesc: {
        fixed: vi.fn(mockBodyDesc),
        kinematicPositionBased: vi.fn(mockBodyDesc),
        kinematicVelocityBased: vi.fn(mockBodyDesc),
        dynamic: vi.fn(mockBodyDesc),
      },
      ColliderDesc: {
        cuboid: vi.fn(mockColliderDesc),
        cylinder: vi.fn(mockColliderDesc),
        ball: vi.fn(mockColliderDesc),
      },
      ActiveEvents: { COLLISION_EVENTS: 1 },
    }
  })

  function makeMode() {
    const mode = new AdventureMode(mockScene as never, mockWorld as never, mockRapier as never)
    // Override the private buildTrack so we don't need to mock 25+ track builders
    const buildTrackSpy = vi.fn(async (trackType: AdventureTrackType) => {
      // Simulate pushing a mesh and a body for the track
      ;(mode as unknown as { adventureTrack: Array<{ dispose: () => void; name: string }> }).adventureTrack.push({
        dispose: hoisted.mockMeshDispose,
        name: `${trackType}-mesh`,
      })
      const body = mockWorld.createRigidBody({})
      ;(mode as unknown as { adventureBodies: Array<{ handle: number }> }).adventureBodies.push(body)
      ;(mode as unknown as { currentStartPos: { x: number; y: number; z: number } }).currentStartPos = { x: 0, y: 10, z: 0 }
    })
    ;(mode as unknown as { buildTrack: typeof buildTrackSpy }).buildTrack = buildTrackSpy
    return { mode, buildTrackSpy }
  }

  it('tears down old meshes and bodies then builds the new track', async () => {
    const { mode, buildTrackSpy } = makeMode()
    const mockBallBody = { setLinvel: vi.fn(), setAngvel: vi.fn(), setTranslation: vi.fn(), collider: vi.fn(() => null) }
    const mockCamera = new (hoisted.MockArcRotateCamera as unknown as new () => unknown)()

    await mode.start(mockBallBody as never, mockCamera as never, undefined, AdventureTrackType.NEON_HELIX)

    // After start, we should have one mesh and one body
    expect(buildTrackSpy).toHaveBeenCalledWith(AdventureTrackType.NEON_HELIX)
    expect(activeBodies.size).toBeGreaterThanOrEqual(1)
    const bodyCountAfterStart = activeBodies.size

    // Switch to the next track
    const result = await mode.switchToTrack(AdventureTrackType.CYBER_CORE)

    expect(result).toBe(true)
    // Old mesh disposed
    expect(hoisted.mockMeshDispose).toHaveBeenCalled()
    // Old body removed from world
    expect(mockWorld.removeRigidBody).toHaveBeenCalled()
    // New track built
    expect(buildTrackSpy).toHaveBeenLastCalledWith(AdventureTrackType.CYBER_CORE)
    // No net leak: same number of bodies as after start (old removed, new added)
    expect(activeBodies.size).toBe(bodyCountAfterStart)
  })

  it('requests a pose snap on start, track switch and respawn (#523)', async () => {
    const { mode } = makeMode()
    const snap = vi.fn()
    mode.setPoseSnapRequester(snap)
    const ball = { setLinvel: vi.fn(), setAngvel: vi.fn(), setTranslation: vi.fn(), collider: vi.fn(() => null) }
    const mockCamera = new (hoisted.MockArcRotateCamera as unknown as new () => unknown)()

    await mode.start(ball as never, mockCamera as never, undefined, AdventureTrackType.NEON_HELIX)
    expect(snap).toHaveBeenCalledTimes(1)
    expect(snap).toHaveBeenLastCalledWith(ball)

    await mode.switchToTrack(AdventureTrackType.CYBER_CORE) // teleportActiveBallsToStart
    expect(snap).toHaveBeenCalledTimes(2)
    expect(snap).toHaveBeenLastCalledWith(ball)

    mode.respawnBallAtStart(ball as never) // drain respawn / fallen-ball recovery
    expect(snap).toHaveBeenCalledTimes(3)
  })

  it('records teardown instrumentation with zero lingering bodies', async () => {
    const { mode } = makeMode()
    const mockBallBody = { setLinvel: vi.fn(), setAngvel: vi.fn(), setTranslation: vi.fn(), collider: vi.fn(() => null) }
    const mockCamera = new (hoisted.MockArcRotateCamera as unknown as new () => unknown)()

    await mode.start(mockBallBody as never, mockCamera as never, undefined, AdventureTrackType.NEON_HELIX)
    await mode.switchToTrack(AdventureTrackType.CYBER_CORE)

    const stats = mode.getLastTeardownStats()
    expect(stats).not.toBeNull()
    expect(stats!.meshesDisposed).toBeGreaterThan(0)
    expect(stats!.bodiesRemoved).toBeGreaterThan(0)
    expect(stats!.lingeringBodies).toBe(0)
  })

  it('records zero lingering bodies after portal open then track switch', async () => {
    const { mode } = makeMode()
    const mockBallBody = { setLinvel: vi.fn(), setAngvel: vi.fn(), setTranslation: vi.fn(), collider: vi.fn(() => null) }
    const mockCamera = new (hoisted.MockArcRotateCamera as unknown as new () => unknown)()

    await mode.start(mockBallBody as never, mockCamera as never, undefined, AdventureTrackType.NEON_HELIX)
    mode.activateExitPortal(AdventureTrackType.NEON_HELIX, 'success', 'EXTENDED_MAP')
    await mode.switchToTrack(AdventureTrackType.CYBER_CORE)

    const stats = mode.getLastTeardownStats()
    expect(stats?.lingeringBodies).toBe(0)
    expect(stats?.exitPortalsRemoved).toBe(1)
  })

  it('updates camera preset without recreating the camera', async () => {
    const { mode } = makeMode()
    const mockBallBody = { setLinvel: vi.fn(), setAngvel: vi.fn(), setTranslation: vi.fn(), collider: vi.fn(() => null) }
    const mockCamera = new (hoisted.MockArcRotateCamera as unknown as new () => unknown)()

    await mode.start(mockBallBody as never, mockCamera as never, undefined, AdventureTrackType.NEON_HELIX)
    const followCam = (mode as unknown as { followCamera: { alpha: number; beta: number } }).followCamera
    expect(followCam).not.toBeNull()

    const initialAlpha = followCam!.alpha

    mode.setAccessibilityConfig({
      reducedMotion: true,
      cameraShakeEnabled: false,
      flashFrequencyMax: 0,
      scanlineIntensity: 0,
      effectIntensity: 1,
      maxCameraShakeIntensity: 0,
      hapticsEnabled: false,
      hapticIntensity: 0,
    })
    await mode.switchToTrack(AdventureTrackType.CYBER_CORE)

    // Camera should have been updated (CYBER_CORE preset differs from NEON_HELIX default)
    expect(followCam!.alpha).not.toBe(initialAlpha)
  })

  it('returns false when adventure is not active', async () => {
    const { mode } = makeMode()
    const result = await mode.switchToTrack(AdventureTrackType.CYBER_CORE)
    expect(result).toBe(false)
  })

  it('emits ZONE_ENTER on a zone change', async () => {
    const { mode } = makeMode()
    const events: string[] = []
    mode.setEventListener((event: string) => {
      events.push(event)
    })

    const mockBallBody = { setLinvel: vi.fn(), setAngvel: vi.fn(), setTranslation: vi.fn(), collider: vi.fn(() => null) }
    const mockCamera = new (hoisted.MockArcRotateCamera as unknown as new () => unknown)()

    await mode.start(mockBallBody as never, mockCamera as never, undefined, AdventureTrackType.NEON_HELIX)
    events.length = 0

    await mode.switchToTrack(AdventureTrackType.CYBER_CORE)

    expect(events).toContain('ZONE_ENTER')
  })

  it('restores ball collision groups when adventure ends', async () => {
    const { mode } = makeMode()
    const setCollisionGroups = vi.fn()
    const mockBallBody = {
      setLinvel: vi.fn(),
      setAngvel: vi.fn(),
      setTranslation: vi.fn(),
      numColliders: vi.fn(() => 1),
      collider: vi.fn(() => ({ setCollisionGroups })),
    }
    const mockCamera = new (hoisted.MockArcRotateCamera as unknown as new () => unknown)()

    await mode.start(mockBallBody as never, mockCamera as never, undefined, AdventureTrackType.NEON_HELIX)
    mode.end()

    expect(setCollisionGroups).toHaveBeenCalledWith(COLLISION_GROUP_PRESETS.BALL)
  })
})

describe('AdventureMode static-scene gate', () => {
  const scene = {
    getEngine: () => ({ getRenderingCanvas: () => ({ addEventListener: vi.fn() }) }),
    activeCamera: null,
    activeCameras: [],
  }
  const world = {
    getRigidBody: vi.fn(() => null),
    removeRigidBody: vi.fn(),
    createRigidBody: vi.fn(),
    createCollider: vi.fn(),
    intersectionPair: vi.fn(() => false),
  }

  function makeGatedMode() {
    const mode = new AdventureMode(scene as never, world as never, {} as never)
    const release = vi.fn()
    const gate = { hold: vi.fn(() => release), invalidate: vi.fn() }
    mode.setStaticSceneGate(gate)
    const internals = mode as unknown as {
      buildTrack: (t: AdventureTrackType) => Promise<void>
      buildTrackUnguarded: (t: AdventureTrackType) => Promise<void>
      clearTrack: () => void
    }
    return { gate, release, internals }
  }

  it('holds the gate across a track build and releases it afterwards', async () => {
    const { gate, release, internals } = makeGatedMode()
    let heldDuringBuild = false
    internals.buildTrackUnguarded = vi.fn(async () => {
      heldDuringBuild = gate.hold.mock.calls.length === 1 && release.mock.calls.length === 0
    })

    await internals.buildTrack(AdventureTrackType.NEON_HELIX)

    expect(gate.hold).toHaveBeenCalledWith('track:build', { shadows: true })
    expect(heldDuringBuild).toBe(true)
    expect(release).toHaveBeenCalledTimes(1)
  })

  it('releases the hold when a track build throws', async () => {
    const { release, internals } = makeGatedMode()
    internals.buildTrackUnguarded = vi.fn(async () => {
      throw new Error('builder blew up')
    })

    await expect(internals.buildTrack(AdventureTrackType.NEON_HELIX)).rejects.toThrow('builder blew up')

    expect(release).toHaveBeenCalledTimes(1)
  })

  it('invalidates the gate before a track is cleared', () => {
    const { gate, internals } = makeGatedMode()
    internals.clearTrack()
    expect(gate.invalidate).toHaveBeenCalledWith('track:clear', { shadows: true })
  })

  it('works without a gate', async () => {
    const mode = new AdventureMode(scene as never, world as never, {} as never)
    const internals = mode as unknown as { buildTrack: (t: AdventureTrackType) => Promise<void>; buildTrackUnguarded: () => Promise<void> }
    internals.buildTrackUnguarded = vi.fn(async () => undefined)
    await expect(internals.buildTrack(AdventureTrackType.NEON_HELIX)).resolves.toBeUndefined()
  })
})

describe('GameSlotAdventure.switchToTrack', () => {
  it('orchestrates teardown, build, cinematic, and UI reset in order', async () => {
    const onTrackStart = vi.fn()
    const uiReset = vi.fn()
    const goalInit = vi.fn()
    const supervisorStart = vi.fn()
    const adventureSwitch = vi.fn().mockReturnValue(true)
    const loadCampaignTrack = vi.fn().mockReturnValue({ success: true })

    const host = {
      display: { setTrackInfo: vi.fn(), setStoryText: vi.fn() } as unknown as import('../src/display/display-core').DisplaySystem,
      effects: null,
      eventBus: { emit: vi.fn(), on: vi.fn() } as unknown as import('../src/core/event-bus').EventBus,
      ballManager: null,
      adventureMode: {
        isActive: vi.fn().mockReturnValue(true),
        switchToTrack: adventureSwitch,
      } as unknown as import('../src/adventure').AdventureMode,
      gameObjects: null,
      mapManager: null,
      scene: {} as import('@babylonjs/core/scene').Scene,
      screens: { score: null },
      score: 42_000,
      adventureCinematicTriggers: { onTrackStart } as unknown as import('../src/adventure/adventure-cinematic-triggers').AdventureCinematicTriggers,
      adventureUIStateManager: { reset: uiReset } as unknown as import('../src/adventure/adventure-ui-state').AdventureUIStateManager,
      adventureGoalTracker: { initializeTrack: goalInit } as unknown as import('../src/adventure/adventure-goal-tracker').AdventureGoalTracker,
      adventureProgressionSupervisor: { startTrack: supervisorStart } as unknown as import('../src/adventure/adventure-progression-supervisor').AdventureProgressionSupervisor,
      physicsController: { rebuildHandleCaches: vi.fn() },
      levelLoader: { loadCampaignTrack } as unknown as import('../src/game/level-loader').LevelLoader,
      updateHUD: vi.fn(),
      getBallPosition: vi.fn().mockReturnValue(null),
      triggerJackpot: vi.fn(),
      setGameState: vi.fn(),
      resetBall: vi.fn(),
      adventureTrackProgression: null,
      accessibility: { reducedMotion: false },
      adventureCinematicSystem: null,
      performanceMonitor: null,
      uiManager: null,
    }

    const slot = new GameSlotAdventure(host)
    await slot.switchToTrack('CYBER_CORE')

    // (a) LevelLoader canonical path invoked (not direct AdventureMode.switchToTrack)
    expect(loadCampaignTrack).toHaveBeenCalledOnce()
    expect(loadCampaignTrack).toHaveBeenCalledWith('CYBER_CORE', { resetBallToPlunger: false })
    expect(adventureSwitch).not.toHaveBeenCalled()

    // (b) Cinematic trigger called once
    expect(onTrackStart).toHaveBeenCalledOnce()
    expect(onTrackStart).toHaveBeenCalledWith('Cyber Core')

    // (c) UI reset called once
    expect(uiReset).toHaveBeenCalledOnce()

    // Goal tracker and supervisor initialized for the new track
    expect(goalInit).toHaveBeenCalledOnce()
    expect(goalInit).toHaveBeenCalledWith(AdventureTrackType.CYBER_CORE)
    expect(supervisorStart).toHaveBeenCalledOnce()
    expect(supervisorStart).toHaveBeenCalledWith('CYBER_CORE', 42_000)

    // Display updated
    expect(host.display.setTrackInfo).toHaveBeenCalledWith('Cyber Core')
    expect(host.display.setStoryText).toHaveBeenCalledWith('ENTERING: Cyber Core')
  })

  it('no-ops when adventure mode is inactive', () => {
    const adventureSwitch = vi.fn().mockReturnValue(true)
    const host = {
      display: { setTrackInfo: vi.fn(), setStoryText: vi.fn() } as unknown as import('../src/display/display-core').DisplaySystem,
      effects: null,
      eventBus: { emit: vi.fn(), on: vi.fn() } as unknown as import('../src/core/event-bus').EventBus,
      ballManager: null,
      adventureMode: {
        isActive: vi.fn().mockReturnValue(false),
        switchToTrack: adventureSwitch,
      } as unknown as import('../src/adventure').AdventureMode,
      gameObjects: null,
      mapManager: null,
      scene: null,
      screens: { score: null },
      score: 0,
      adventureCinematicTriggers: null,
      adventureUIStateManager: null,
      adventureGoalTracker: null,
      adventureProgressionSupervisor: null,
      physicsController: null,
      levelLoader: null,
      updateHUD: vi.fn(),
      getBallPosition: vi.fn().mockReturnValue(null),
      triggerJackpot: vi.fn(),
      setGameState: vi.fn(),
      resetBall: vi.fn(),
      adventureTrackProgression: null,
      accessibility: { reducedMotion: false },
      adventureCinematicSystem: null,
      performanceMonitor: null,
      uiManager: null,
    }

    const slot = new GameSlotAdventure(host)
    slot.switchToTrack('CYBER_CORE')

    expect(adventureSwitch).not.toHaveBeenCalled()
  })
})
