import { chromium, expect, test, type Page, type TestInfo } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { deflateRawSync } from 'node:zlib'
import type { MachineDescriptor } from '../src/schemas/machine'
import type { Mesh } from '@babylonjs/core/Meshes/mesh'
import type { QualityTier } from '../src/game-elements/visual-palette'

// Babylon keeps thin-instance colours in this private CPU mirror of the GPU buffer.
type LampMesh = Mesh & { _userThinInstanceBuffersStorage: { data: { instanceColor: Float32Array } } }

function fixture(): MachineDescriptor {
  const machine = JSON.parse(readFileSync(new URL('../public/machines/classic.json', import.meta.url), 'utf8')) as MachineDescriptor
  machine.id = 'lamp-fixture'
  machine.name = 'Lamp insert fixture'
  machine.lamps = { lock: { x: 0, z: -5, radius: 0.65, color: '#ffd700' } }
  machine.rules.program = { handlers: [
    { on: 'lane', do: [{ light: 'inlane-left' }, { light: 'lock' }] },
    { on: 'target', do: [{ unlight: 'inlane-left' }, { unlight: 'lock' }] },
  ] }
  return machine
}

async function colors(page: Page): Promise<number[]> {
  return page.evaluate(() => {
    const mesh = window.game?.scene?.getMeshByName('rules-lamps') as LampMesh | null
    return mesh ? Array.from(mesh._userThinInstanceBuffersStorage.data.instanceColor) : []
  })
}

async function verifyInserts(page: Page, renderer: string, info: TestInfo): Promise<void> {
  const polling = { timeout: 30_000 }
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.setViewportSize({ width: 640, height: 360 })
  const hash = `#machine=v1.${deflateRawSync(JSON.stringify(fixture())).toString('base64url')}`
  await page.goto(`/?renderer=${renderer}&noopt=1${hash}`)
  await page.waitForFunction(() => window.game?.ready, undefined, { timeout: 90_000 })
  expect(await page.evaluate(() => window.currentRenderer)).toBe(renderer)
  // HIGH compiles the adventure track's shaders for longer than the polls below on software WebGPU.
  await page.evaluate(() => window.game!.renderer.applyQualityTier('medium' as QualityTier))
  await page.evaluate(async () => {
    const g = window.game!
    await g.startGame()
  })
  await expect.poll(() => colors(page), { timeout: 90_000 }).toHaveLength(8)
  expect((await colors(page))[1]).toBeCloseTo(0.2 * 217 / 255)
  expect((await colors(page))[4]).toBeCloseTo(0.2)

  const placement = await page.evaluate(() => {
    const g = window.game!
    const mesh = g.scene!.getMeshByName('rules-lamps') as Mesh
    const matrices = mesh.thinInstanceGetWorldMatrices()
    return {
      count: mesh.thinInstanceCount,
      parent: mesh.parent?.name,
      positions: matrices.map((m) => m.getTranslation().asArray()),
      alwaysActive: mesh.alwaysSelectAsActiveMesh,
    }
  })
  expect(placement).toMatchObject({ count: 2, parent: 'playfieldGroup', alwaysActive: true })
  expect(placement.positions[0]).toEqual([-5.5, expect.closeTo(-0.93), -8])
  expect(placement.positions[1]).toEqual([0, expect.closeTo(-0.93), -5])

  // Finish the presentation-only fog ease without waiting hundreds of software-rendered frames.
  await page.evaluate(() => window.game!.effects?.updateAtmosphere(0.5))
  await page.waitForFunction(() => window.game?.staticSceneGate?.getStats().state === 'frozen', undefined, { timeout: 90_000 })
  const before = await page.evaluate(() => window.game!.staticSceneGate!.getStats())
  await page.evaluate(() => window.game!.physicsController!.scoringBridge.dispatchRules('lane', { id: 'inlane-left', kind: 'inlane' }))
  await expect.poll(async () => (await colors(page))[4], polling).toBe(1)
  const after = await page.evaluate(() => window.game!.staticSceneGate!.getStats())
  // Fog can independently thaw during play. A colour upload must not change the mesh signature.
  const nonFog = (stats: typeof before) => stats.reasons.filter(([reason]) => reason !== 'fog')
  expect(nonFog(after)).toEqual(nonFog(before))

  const draws = await page.evaluate(() => {
    const g = window.game!
    const mesh = g.scene!.getMeshByName('rules-lamps') as Mesh
    let draws = 0
    const observer = mesh.onBeforeDrawObservable.add(() => { draws++ })
    g.scene!.render()
    mesh.onBeforeDrawObservable.remove(observer)
    return draws
  })
  expect(draws).toBe(1)

  if (renderer === 'webgl2') {
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.evaluate(() => new Promise<void>((resolve) => {
      const scene = window.game!.scene!
      let frames = 0
      const observer = scene.onAfterRenderObservable.add(() => {
        if (++frames < 2) return
        scene.onAfterRenderObservable.remove(observer)
        resolve()
      })
    }))
    // Put the ball above the drawn lane for the deck-vs-physics alignment screenshot.
    const cameraPose = await page.evaluate(() => {
      const g = window.game!
      const body = g.ballManager!.getBallBody()!
      g.frameScheduler.pause()
      const camera = g.tableCam!
      const pose = { position: camera.position.asArray(), target: camera.target.asArray() }
      camera.position.set(-5.5, 12, -8.01)
      camera.setTarget(camera.target.clone().set(-5.5, 1.6, -8))
      body.setTranslation({ x: -5.5, y: 2, z: -8 }, true)
      body.setLinvel({ x: 0, y: 0, z: 0 }, true)
      const mesh = g.physicsController!.getBallMeshForBody(body)!
      mesh.setAbsolutePosition(mesh.position.clone().set(-5.5, 2, -8))
      mesh.computeWorldMatrix(true)
      g.staticSceneGate?.invalidate('screenshot-framing')
      g.scene!.render()
      return pose
    })
    const screenshot = info.outputPath('ball-on-lit-lane.png')
    await page.screenshot({ path: screenshot })
    await info.attach('ball on a lit lane (drawn deck)', { path: screenshot, contentType: 'image/png' })
    await page.setViewportSize({ width: 640, height: 360 })
    await page.evaluate((pose) => {
      const g = window.game!
      g.tableCam!.position.set(pose.position[0]!, pose.position[1]!, pose.position[2]!)
      g.tableCam!.setTarget(g.tableCam!.target.clone().set(pose.target[0]!, pose.target[1]!, pose.target[2]!))
      g.frameScheduler.resume()
    }, cameraPose)
  }

  await page.evaluate(() => window.game!.physicsController!.scoringBridge.dispatchRules('target'))
  await expect.poll(async () => (await colors(page))[4], polling).toBeCloseTo(0.2)

  // Real start paths, not game:start: all create a new RulesEngine.
  for (const state of ['GAME_OVER', 'PAUSED'] as const) {
    const reset = await page.evaluate(async (state) => {
      const g = window.game!
      const bridge = g.physicsController!.scoringBridge
      bridge.dispatchRules('lane')
      const old = bridge.getRulesEngine()
      const typesPath = '/src/game-elements/types.ts'
      const { GameState } = await import(typesPath) as typeof import('../src/game-elements/types')
      g.setGameState(GameState[state])
      await g.startGame()
      g.physicsController!.updateVisuals()
      return { changed: old !== bridge.getRulesEngine(), lit: bridge.getRulesEngine().isLit('lock') }
    }, state)
    expect(reset).toEqual({ changed: true, lit: false })
    await expect.poll(async () => (await colors(page))[4], polling).toBeCloseTo(0.2)
  }

  const replay = await page.evaluate(async () => {
    const g = window.game!
    const bridge = g.physicsController!.scoringBridge
    const tape = g.replayRecorder.stop(g.score)
    bridge.dispatchRules('lane')
    const old = bridge.getRulesEngine()
    if (!tape) throw new Error('fixture run did not record a tape')
    g.replayRunner.load(tape, true)
    await g.startGame()
    g.physicsController!.updateVisuals()
    return { changed: old !== bridge.getRulesEngine(), lit: bridge.getRulesEngine().isLit('lock') }
  })
  expect(replay).toEqual({ changed: true, lit: false })
  await expect.poll(async () => (await colors(page))[4], polling).toBeCloseTo(0.2)
  await page.evaluate(() => { window.game!.replayRunner.stop(); window.game!.startAdventureMode() })
  await page.waitForFunction(() => window.game?.adventureMode?.isActive(), undefined, { timeout: 30_000 })
  await expect.poll(() => page.evaluate(() => window.game!.scene!.getMeshByName('rules-lamps')!.isEnabled()), polling).toBe(false)
  await page.evaluate(() => {
    window.game!.physicsController!.scoringBridge.dispatchRules('lane')
    window.game!.endAdventureMode()
  })
  await expect.poll(() => page.evaluate(() => window.game!.scene!.getMeshByName('rules-lamps')!.isEnabled()), polling).toBe(true)
  await expect.poll(async () => (await colors(page))[4], polling).toBe(1)
  expect(errors).toEqual([])
}

test.describe('rules lamp inserts', () => {
  test.setTimeout(240_000)

  test('WebGL2: placement, frozen colours, run resets and adventure', async ({ page }, info) => {
    await verifyInserts(page, 'webgl2', info)
  })

  test('WebGPU: placement, frozen colours, run resets and adventure', async ({ baseURL }, info) => {
    const browser = await chromium.launch({ args: [
      '--no-sandbox', '--enable-unsafe-webgpu', '--enable-features=Vulkan',
      '--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader',
      '--disable-vulkan-surface', '--use-angle=swiftshader',
    ] })
    try {
      const page = await browser.newPage({ baseURL })
      await page.route('**/__lamp-gpu-probe', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>adapter probe</title>' }))
      await page.goto('/__lamp-gpu-probe')
      const adapter = await page.evaluate(async () => {
        const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu
        return !!(await gpu?.requestAdapter())
      })
      if (process.env.WEBGPU_CI === '1') expect(adapter).toBe(true)
      test.skip(!adapter, 'no WebGPU adapter available')
      await verifyInserts(page, 'webgpu', info)
    } finally {
      await browser.close()
    }
  })

  test('a lamp-free run never requests the board chunk', async ({ page }) => {
    const requests: string[] = []
    page.on('request', (request) => { if (/lamp-board/.test(request.url())) requests.push(request.url()) })
    await page.goto('/?renderer=webgl2')
    await page.waitForFunction(() => window.game?.ready, undefined, { timeout: 90_000 })
    await page.evaluate(async () => { await window.game!.startGame(); window.game!.physicsController!.updateVisuals() })
    expect(requests).toEqual([])
    expect(await page.evaluate(() => window.game!.scene!.getMeshByName('rules-lamps'))).toBeNull()
  })
})
