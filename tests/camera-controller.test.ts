import { describe, expect, it } from 'vitest'
import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import { CameraController, CameraMode, QualityTier, type CameraRuntimePolicy } from '../src/game-elements'

function createPolicy(overrides: Partial<CameraRuntimePolicy> = {}): CameraRuntimePolicy {
  return {
    reducedMotion: false,
    photosensitiveMode: false,
    qualityTier: QualityTier.MEDIUM,
    ...overrides,
  }
}

function createCameraStub() {
  return {
    target: new Vector3(0, 0, 2),
    fov: 0.9,
  } as unknown as import('@babylonjs/core/Cameras/targetCamera').TargetCamera
}

function createFramedStub() {
  return {
    position: new Vector3(0, 16, -21),
    target: new Vector3(0, 2, 6),
    fov: 0.85,
    setTarget(t: Vector3) { this.target = t },
  }
}

const asCamera = (stub: ReturnType<typeof createFramedStub>) =>
  stub as unknown as import('@babylonjs/core/Cameras/targetCamera').TargetCamera

describe('CameraController', () => {
  it('widens FOV under sustained high speed and stays bounded', () => {
    const tableCam = createCameraStub()
    const controller = new CameraController(tableCam)
    const ballPos = new Vector3(0, 0, 0)
    const lowVelocity = new Vector3(0, 0, 1)
    const highVelocity = new Vector3(0, 0, 30)

    for (let i = 0; i < 20; i += 1) {
      controller.update(1 / 60, ballPos, lowVelocity, CameraMode.IDLE, createPolicy())
    }
    const baselineFov = tableCam.fov

    for (let i = 0; i < 45; i += 1) {
      controller.update(1 / 60, ballPos, highVelocity, CameraMode.IDLE, createPolicy())
    }

    expect(tableCam.fov).toBeGreaterThan(baselineFov)
    expect(tableCam.fov).toBeLessThanOrEqual(1.05)
  })

  it('resets dynamic camera response immediately in reduced motion mode', () => {
    const tableCam = createCameraStub()
    const controller = new CameraController(tableCam)
    const ballPos = new Vector3(2, 0, -4)
    const highVelocity = new Vector3(0, 0, 30)

    for (let i = 0; i < 30; i += 1) {
      controller.update(1 / 60, ballPos, highVelocity, CameraMode.IDLE, createPolicy())
    }
    expect(tableCam.fov).toBeGreaterThan(0.9)

    controller.notifyImpact(new Vector3(4, 0, -8), 1)
    controller.update(1 / 60, ballPos, highVelocity, CameraMode.IDLE, createPolicy({ reducedMotion: true }))

    expect(tableCam.fov).toBeCloseTo(0.9, 5)
  })

  it('keeps legacy behavior on low quality tier', () => {
    const tableCam = createCameraStub()
    const controller = new CameraController(tableCam)
    const ballPos = new Vector3(0, 0, -6)
    const highVelocity = new Vector3(0, 0, 35)

    for (let i = 0; i < 50; i += 1) {
      controller.update(1 / 60, ballPos, highVelocity, CameraMode.IDLE, createPolicy({ qualityTier: QualityTier.LOW }))
    }

    expect(tableCam.fov).toBeCloseTo(0.9, 5)
  })

  it('shows the whole machine on the menu and restores the exact gameplay view', () => {
    const tableCam = {
      position: new Vector3(0, 16, -21),
      target: new Vector3(0, 2, 6),
      fov: 0.85,
      setTarget(t: Vector3) { this.target = t },
    }
    const controller = new CameraController(
      tableCam as unknown as import('@babylonjs/core/Cameras/targetCamera').TargetCamera,
    )
    controller.setMachineView(true)
    controller.setMachineView(true) // entering twice must not record the menu pose as the gameplay one
    expect(tableCam.position.y).toBeGreaterThan(16)
    controller.setMachineView(false)
    expect([tableCam.position.x, tableCam.position.y, tableCam.position.z]).toEqual([0, 16, -21])
    expect([tableCam.target.x, tableCam.target.y, tableCam.target.z]).toEqual([0, 2, 6])
  })

  it('frames a portrait canvas from above, and puts the landscape view back', () => {
    const tableCam = createFramedStub()
    const controller = new CameraController(asCamera(tableCam))

    controller.setViewAspect(0.57)
    expect(tableCam.position.y).toBeGreaterThan(40)
    const tallFov = tableCam.fov
    expect(tallFov).toBeGreaterThan(0.85)

    // The ball does not pan the portrait view: the whole table is already in it.
    for (let i = 0; i < 40; i += 1) {
      controller.update(1 / 60, new Vector3(6, 0, -9), new Vector3(0, 0, 30), CameraMode.IDLE, createPolicy())
    }
    expect([tableCam.target.x, tableCam.target.z]).toEqual([0.75, 5.8])
    expect(tableCam.fov).toBe(tallFov)

    controller.setViewAspect(1 / 1.1)
    expect([tableCam.position.x, tableCam.position.y, tableCam.position.z]).toEqual([0, 16, -21])
    expect([tableCam.target.x, tableCam.target.y, tableCam.target.z]).toEqual([0, 2, 6])
    expect(tableCam.fov).toBeCloseTo(0.85, 5)
  })

  it('still follows the ball on a portrait canvas when the follow camera is on', () => {
    const tableCam = createFramedStub()
    const controller = new CameraController(asCamera(tableCam))
    controller.setViewAspect(0.57)
    for (let i = 0; i < 60; i += 1) {
      controller.update(1 / 60, new Vector3(6, 0, -9), new Vector3(0, 0, 0), CameraMode.BALL_FOLLOW, createPolicy())
    }
    expect(tableCam.target.x).toBeGreaterThan(1)
    expect(tableCam.target.z).toBeLessThan(0)
  })

  it('keeps the menu view over a resize, then returns to the framing of the new shape', () => {
    const tableCam = createFramedStub()
    const controller = new CameraController(asCamera(tableCam))
    controller.setMachineView(true)
    const menuHeight = tableCam.position.y

    controller.setViewAspect(0.57)
    expect(tableCam.position.y).toBe(menuHeight)
    expect(tableCam.fov).toBeGreaterThan(0.85) // widened, so the machine's sides stay in view

    controller.setMachineView(false)
    expect(tableCam.position.y).toBeGreaterThan(40)

    controller.setMachineView(true)
    controller.setViewAspect(1 / 1.1)
    controller.setMachineView(false)
    expect([tableCam.position.x, tableCam.position.y, tableCam.position.z]).toEqual([0, 16, -21])
  })
})
