/**
 * PostProcessManager owns the scene post-process graph's plan (#461 Slice B): it resolves the tier,
 * plans the nodes, builds the graph lazily, re-plans on quality / accessibility, and degrades one
 * tier at a time when WebGPU reports a uniform-buffer overflow (all the way when the graph cannot be
 * built). The graph itself is faked here (frame-graph-runtime is the lazy chunk); what the real one
 * does to pixels is asserted in tests/scene-frame-graph.spec.ts.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QualityTier } from '../src/game-elements/visual-language'
import { OVERFLOW_SETTLE_FRAMES, PostProcessManager } from '../src/game/game-post-process'
import type { SceneGraphPlan } from '../src/game/scene-graph-plan'
import { ScenePostController } from '../src/game/scene-post-controller'
import {
  getGpuDegrades,
  getGpuProbe,
  resetGpuDegradesForTests,
  setActiveGpuFeatureLevel,
} from '../src/engine/gpu-degrade-telemetry'

interface FakeGraph {
  plans: SceneGraphPlan[]
  disposed: boolean
  rebuild: (plan: SceneGraphPlan) => Promise<void>
  dispose: () => void
  getInfo: () => { nodes: string[]; building: boolean }
}

const runtime = vi.hoisted(() => ({
  created: [] as Array<{ plan: SceneGraphPlan; graph: FakeGraph }>,
  failNextCreate: null as Error | null,
  gate: null as Promise<void> | null,
}))

vi.mock('../src/frame-graph-runtime', () => ({
  SceneFrameGraph: {
    async create(
      options: { controller: ScenePostController },
      plan: SceneGraphPlan,
    ): Promise<FakeGraph> {
      if (runtime.gate) await runtime.gate
      if (runtime.failNextCreate) {
        const err = runtime.failNextCreate
        runtime.failNextCreate = null
        throw err
      }
      const graph: FakeGraph = {
        plans: [plan],
        disposed: false,
        async rebuild(next) {
          graph.plans.push(next)
        },
        dispose() {
          graph.disposed = true
          options.controller.attach(null)
        },
        getInfo: () => ({ nodes: ['scene:render', ...graph.plans.at(-1)!.nodes.map((n) => `scene:${n}`)], building: false }),
      }
      options.controller.attach({ requestRebuild: () => undefined, dispose: () => graph.dispose() })
      runtime.created.push({ plan, graph })
      return graph
    },
  },
}))

type ErrorListener = (event: unknown) => void

function makeHost(opts: { webgpuCap?: number; reducedMotion?: boolean } = {}) {
  const device = (() => {
    const listeners: ErrorListener[] = []
    return {
      listeners,
      addEventListener: (_type: string, cb: ErrorListener) => listeners.push(cb),
      removeEventListener: (_type: string, cb: ErrorListener) => {
        const i = listeners.indexOf(cb)
        if (i >= 0) listeners.splice(i, 1)
      },
    }
  })()
  const webgpu = opts.webgpuCap !== undefined
  const engine = {
    getClassName: () => (webgpu ? 'WebGPUEngine' : 'Engine'),
    isWebGPU: webgpu,
    currentLimits: webgpu ? { maxUniformBuffersPerShaderStage: opts.webgpuCap } : undefined,
    _device: webgpu ? device : undefined,
    getCaps: () => ({ maxDrawBuffers: 8, textureFloatRender: true }),
    getDeltaTime: () => 16,
  }
  const imageProcessingConfiguration = {
    applyByPostProcess: false,
    toneMappingEnabled: false,
    toneMappingType: 0,
  }
  const scene = {
    onBeforeRenderObservable: { add: vi.fn() },
    imageProcessingConfiguration,
    getEngine: () => engine,
    materials: [],
  }
  const host = {
    engine,
    signal: new AbortController().signal,
    scene,
    accessibility: { reducedMotion: opts.reducedMotion ?? false, effectIntensity: 1 },
    qualityTier: QualityTier.MEDIUM,
    tableCam: { position: { set: vi.fn(), copyFrom: vi.fn() } },
    bloomPipeline: null as ScenePostController | null,
    staticSceneGate: { invalidate: vi.fn() },
    eventBus: undefined,
    postProcessDegraded: false,
    effects: { setPipeline: vi.fn(), setQualityTier: vi.fn() },
  }
  return { host, device, config: imageProcessingConfiguration }
}

/** Wait for every build the manager has queued (the dynamic import of the runtime included). */
async function settle(manager: PostProcessManager): Promise<void> {
  await vi.waitFor(() => {
    if (manager.getGraphInfo().pending) throw new Error('graph build still pending')
  })
}

const OVERFLOW =
  'The number of uniform buffers (13) in the Fragment stage exceeds the maximum per-stage limit (12).'
const INVALID_PIPELINE = '[Invalid RenderPipeline "scene"] is invalid due to a previous error.'

type FakeHost = ReturnType<typeof makeHost>

function report(fake: FakeHost, message: string): void {
  fake.device.listeners[0]?.({ error: { message } })
}

/** Render `count` frames: run what the manager registered on `onBeforeRenderObservable`. */
function frames(fake: FakeHost, count: number): void {
  for (let i = 0; i < count; i++) {
    for (const [tick] of fake.host.scene.onBeforeRenderObservable.add.mock.calls) (tick as () => void)()
  }
}

/** The ring buffer's runtime entries, as `from → to`. */
function steps(): string[] {
  return getGpuDegrades()
    .filter((d) => d.path === 'postprocess-tier-runtime')
    .map((d) => d.detail!.split(':')[0]!)
}

function setQuery(search: string): void {
  ;(globalThis as { window?: unknown }).window = { location: { search } }
}

describe('PostProcessManager', () => {
  beforeEach(() => {
    resetGpuDegradesForTests()
    runtime.created.length = 0
    runtime.failNextCreate = null
    runtime.gate = null
    setQuery('')
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    delete (globalThis as { window?: unknown }).window
  })

  it('builds the graph for the tier: WebGL2 gets the full node set, and the probe says so', async () => {
    const { host, config } = makeHost()
    const manager = new PostProcessManager(host as never)
    manager.setup()
    await settle(manager)

    expect(host.bloomPipeline).toBeInstanceOf(ScenePostController)
    expect(runtime.created).toHaveLength(1)
    expect(runtime.created[0]!.plan.nodes).toEqual(['bloom', 'imageProcessing', 'sharpen', 'fxaa'])
    expect(manager.getGraphInfo().graph?.nodes).toEqual([
      'scene:render', 'scene:bloom', 'scene:imageProcessing', 'scene:sharpen', 'scene:fxaa',
    ])
    expect(getGpuProbe().postProcessTier).toBe('full')
    expect(getGpuDegrades()).toEqual([])
    // Materials leave tone mapping to the node from the first compile, not once the chunk arrives.
    expect(config.applyByPostProcess).toBe(true)
    expect(host.bloomPipeline!.imageProcessing).not.toBeNull()
  })

  it('a 12-buffer WebGPU adapter boots at tier full, with the nodes WebGL2 gets', async () => {
    setActiveGpuFeatureLevel('core')
    const { host, config } = makeHost({ webgpuCap: 12 })
    const manager = new PostProcessManager(host as never)
    manager.setup()
    await settle(manager)

    expect(runtime.created[0]!.plan.nodes).toEqual(['bloom', 'imageProcessing', 'sharpen', 'fxaa'])
    expect(host.postProcessDegraded).toBe(false)
    expect(config.applyByPostProcess).toBe(true)
    expect(getGpuDegrades()).toEqual([])
    expect(getGpuProbe()).toMatchObject({ postProcessTier: 'full', maxUniformBuffersPerShaderStage: 12 })
  })

  it('tone maps with Khronos Neutral by default; ?tonemap=off and =aces override it (#672)', async () => {
    const grade = async (query: string) => {
      setQuery(query)
      const { host, config } = makeHost()
      const manager = new PostProcessManager(host as never)
      manager.setup()
      await settle(manager)
      return { node: host.bloomPipeline!.imageProcessingState, materials: config }
    }
    expect((await grade('')).node).toMatchObject({ toneMappingEnabled: true, toneMappingType: 2 })
    expect((await grade('?tonemap=aces')).node).toMatchObject({ toneMappingEnabled: true, toneMappingType: 1 })
    const off = await grade('?tonemap=off')
    expect(off.node.toneMappingEnabled).toBe(false)
    expect(off.materials.toneMappingEnabled).toBe(false)
  })

  it('tone maps in the materials too when post-processing is off', () => {
    setQuery('?nopp=1')
    const { host, config } = makeHost()
    new PostProcessManager(host as never).setup()
    expect(config).toMatchObject({ toneMappingEnabled: true, toneMappingType: 2 })
  })

  it('?nopp=1 builds nothing: no controller, no graph', async () => {
    setQuery('?nopp=1')
    const { host } = makeHost()
    const manager = new PostProcessManager(host as never)
    manager.setup()
    await settle(manager)

    expect(host.bloomPipeline).toBeNull()
    expect(runtime.created).toEqual([])
    expect(manager.getGraphInfo()).toMatchObject({ plan: null, graph: null })
  })

  it('a forced overflow steps down one level at a time, each step in the ring buffer', async () => {
    setActiveGpuFeatureLevel('compatibility')
    const fake = makeHost({ webgpuCap: 12 })
    const { host, config } = fake
    const manager = new PostProcessManager(host as never)
    manager.setup()
    await settle(manager)
    manager.applyQualityTier(QualityTier.HIGH)
    await settle(manager)
    const graph = runtime.created[0]!.graph
    expect(graph.plans.at(-1)!.nodes).toContain('ssao')

    // full → conservative: the HIGH-only nodes go, the grade stays.
    report(fake, OVERFLOW)
    await settle(manager)
    expect(graph.plans.at(-1)!.nodes).toEqual(['bloom', 'imageProcessing', 'sharpen', 'fxaa'])
    expect(host.postProcessDegraded).toBe(true)
    expect(steps()).toEqual(['full → conservative'])
    expect(getGpuDegrades()[0]).toMatchObject({ featureLevel: 'compatibility' })
    expect(getGpuDegrades()[0]!.detail).toContain('runtime validation: The number of uniform buffers (13)')

    // conservative → bloom-only: image processing goes.
    frames(fake, OVERFLOW_SETTLE_FRAMES)
    report(fake, OVERFLOW)
    await settle(manager)
    expect(graph.plans.at(-1)!.nodes).toEqual(['bloom'])
    expect(host.bloomPipeline!.imageProcessing).toBeNull()
    expect(steps()).toEqual(['full → conservative', 'conservative → bloom-only'])

    // bloom-only → none: graph disposed, controller gone, materials grade for themselves again.
    frames(fake, OVERFLOW_SETTLE_FRAMES)
    report(fake, OVERFLOW)
    await settle(manager)
    expect(graph.disposed).toBe(true)
    expect(host.bloomPipeline).toBeNull()
    expect(host.effects.setPipeline).toHaveBeenCalledWith(null)
    expect(config.applyByPostProcess).toBe(false)
    expect(manager.getGraphInfo().plan?.nodes).toEqual([])
    expect(steps()).toEqual(['full → conservative', 'conservative → bloom-only', 'bloom-only → none'])
    expect(getGpuProbe().postProcessTier).toBe('none')

    // Below none there is nothing to record or rebuild.
    frames(fake, OVERFLOW_SETTLE_FRAMES)
    report(fake, OVERFLOW)
    expect(steps()).toHaveLength(3)
  })

  it('the errors one overflow raises are one step, until the new graph has had time to run', async () => {
    const fake = makeHost({ webgpuCap: 12 })
    const manager = new PostProcessManager(fake.host as never)
    manager.setup()
    await settle(manager)
    manager.applyQualityTier(QualityTier.HIGH)
    await settle(manager)

    // Dawn reports the layout, then the pipeline layout, then every frame that draws with it.
    report(fake, OVERFLOW)
    report(fake, OVERFLOW)
    report(fake, INVALID_PIPELINE)
    await settle(manager)
    frames(fake, OVERFLOW_SETTLE_FRAMES - 1)
    report(fake, INVALID_PIPELINE)
    expect(steps()).toEqual(['full → conservative'])

    // Still broken after the hold: the step did not remove it, so go again.
    frames(fake, 1)
    report(fake, INVALID_PIPELINE)
    await settle(manager)
    expect(steps()).toEqual(['full → conservative', 'conservative → bloom-only'])
  })

  it('passes straight through a level that removes no node, and still records it', async () => {
    const fake = makeHost({ webgpuCap: 12 })
    const manager = new PostProcessManager(fake.host as never)
    manager.setup()
    await settle(manager)

    // MEDIUM has no HIGH-only node, so `conservative` would build the graph that just failed.
    report(fake, OVERFLOW)
    await settle(manager)
    expect(runtime.created[0]!.graph.plans.at(-1)!.nodes).toEqual(['bloom'])
    expect(steps()).toEqual(['full → conservative', 'conservative → bloom-only'])
  })

  it('an invalid pipeline with no overflow behind it is not a reason to degrade', async () => {
    const fake = makeHost({ webgpuCap: 12 })
    const manager = new PostProcessManager(fake.host as never)
    manager.setup()
    await settle(manager)
    report(fake, INVALID_PIPELINE)
    expect(getGpuDegrades()).toEqual([])
    expect(runtime.created[0]!.graph.plans).toHaveLength(1)
  })

  it('ignores WebGPU errors that are not uniform-buffer overflows', async () => {
    const { host, device } = makeHost({ webgpuCap: 24 })
    const manager = new PostProcessManager(host as never)
    manager.setup()
    await settle(manager)
    device.listeners[0]!({ error: { message: 'Dimension (Cube) must match textureBindingViewDimension' } })
    expect(runtime.created[0]!.graph.disposed).toBe(false)
    expect(host.bloomPipeline).not.toBeNull()
    expect(getGpuDegrades()).toEqual([])
  })

  it('a graph that cannot be built is tier none: recorded as a runtime degrade, post-processing off', async () => {
    runtime.failNextCreate = new Error('chunk fetch failed')
    const { host, config } = makeHost()
    const manager = new PostProcessManager(host as never)
    manager.setup()
    await settle(manager)

    expect(host.bloomPipeline).toBeNull()
    expect(host.postProcessDegraded).toBe(true)
    expect(config.applyByPostProcess).toBe(false)
    expect(manager.getGraphInfo().error).toBe('chunk fetch failed')
    const entry = getGpuDegrades().find((d) => d.path === 'postprocess-tier-runtime')
    expect(entry!.detail).toContain('full → none')
    expect(entry!.detail).toContain('scene graph build failed: chunk fetch failed')
  })

  it('a quality tier change re-plans: LOW drops sharpen, MEDIUM brings it back', async () => {
    const { host } = makeHost()
    const manager = new PostProcessManager(host as never)
    manager.setup()
    await settle(manager)
    const graph = runtime.created[0]!.graph

    manager.applyQualityTier(QualityTier.LOW)
    await settle(manager)
    expect(graph.plans.at(-1)!.nodes).toEqual(['bloom', 'imageProcessing', 'fxaa'])
    expect(host.bloomPipeline).toMatchObject({ bloomKernel: 16, bloomScale: 0.2 })
    expect(host.bloomPipeline!.bloomWeight).toBeLessThanOrEqual(0.12)

    manager.applyQualityTier(QualityTier.MEDIUM)
    await settle(manager)
    expect(graph.plans.at(-1)!.nodes).toEqual(['bloom', 'imageProcessing', 'sharpen', 'fxaa'])
    expect(host.bloomPipeline).toMatchObject({ bloomKernel: 32, bloomScale: 0.35 })
    expect(runtime.created).toHaveLength(1) // one graph, rebuilt, not recreated
  })

  it('a second re-plan to the same graph does not lose the build still queued', async () => {
    const { host } = makeHost()
    const manager = new PostProcessManager(host as never)
    manager.setup()
    await settle(manager)
    const graph = runtime.created[0]!.graph

    // Both in one task, as a settings change does: the queued LOW build is for a plan the sync replaces.
    manager.applyQualityTier(QualityTier.LOW)
    manager.syncAccessibility()
    await settle(manager)

    expect(graph.plans.at(-1)!.nodes).toEqual(['bloom', 'imageProcessing', 'fxaa'])
  })

  it('applying the tier it already has does not rebuild', async () => {
    const { host } = makeHost()
    const manager = new PostProcessManager(host as never)
    manager.setup()
    await settle(manager)
    const graph = runtime.created[0]!.graph
    manager.applyQualityTier(QualityTier.MEDIUM)
    await settle(manager)
    expect(graph.plans).toHaveLength(1)
  })

  it('HIGH-only nodes are planned on HIGH only where the context can afford them', async () => {
    const afford = makeHost()
    const manager = new PostProcessManager(afford.host as never)
    manager.setup()
    await settle(manager)
    manager.applyQualityTier(QualityTier.HIGH)
    await settle(manager)
    expect(runtime.created[0]!.graph.plans.at(-1)!.nodes).toEqual([
      'ssao', 'ssr', 'motionBlur', 'bloom', 'imageProcessing', 'sharpen', 'fxaa',
    ])

    const few = makeHost()
    few.host.engine.getCaps = () => ({ maxDrawBuffers: 2, textureFloatRender: true })
    const second = new PostProcessManager(few.host as never)
    second.setup()
    await settle(second)
    second.applyQualityTier(QualityTier.HIGH)
    await settle(second)
    expect(runtime.created[1]!.graph.plans.at(-1)!.nodes).toEqual(['bloom', 'imageProcessing', 'sharpen', 'fxaa'])
    expect(few.host.postProcessDegraded).toBe(true)
  })

  it('syncAccessibility: reduced motion drops bloom, sharpen and the vignette; off brings them back', async () => {
    const { host } = makeHost()
    const manager = new PostProcessManager(host as never)
    manager.setup()
    await settle(manager)
    const graph = runtime.created[0]!.graph

    host.accessibility = { reducedMotion: true, effectIntensity: 1 }
    manager.syncAccessibility()
    await settle(manager)
    expect(graph.plans.at(-1)).toMatchObject({ nodes: ['imageProcessing', 'fxaa'], vignette: false })
    expect(host.bloomPipeline!.imageProcessingState.vignetteEnabled).toBe(false)

    host.accessibility = { reducedMotion: false, effectIntensity: 1 }
    manager.syncAccessibility()
    await settle(manager)
    expect(graph.plans.at(-1)!.nodes).toEqual(['bloom', 'imageProcessing', 'sharpen', 'fxaa'])
  })

  it('dispose() disposes the graph and the controller once, even while a build is still pending', async () => {
    let release!: () => void
    runtime.gate = new Promise<void>((resolve) => { release = resolve })
    const { host } = makeHost()
    const manager = new PostProcessManager(host as never)
    manager.setup()
    expect(manager.getGraphInfo().pending).toBe(true)

    manager.dispose()
    manager.dispose()
    release()
    await settle(manager)

    // The build finished after dispose: it must not install a graph into a disposed manager.
    expect(runtime.created.every((c) => c.graph.disposed)).toBe(true)
    expect(manager.getGraphInfo().graph).toBeNull()
    expect(host.bloomPipeline).toBeNull()
  })
})
