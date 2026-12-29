import { chromium, expect, test, type Page } from '@playwright/test'
import type { QualityTier } from '../src/game-elements/visual-palette'
import type { BootedGameWindow } from './game-test-handle'
import { DRAWN, presentedMean } from './helpers/presented-frame'

/**
 * Opt-in: what every WebGPU pipeline binds, measured, on a device limited to 12 uniform buffers per
 * shader stage (the WebGPU spec default, and the most a D3D12 adapter reports).
 *
 *   WEBGPU_CI=1 npx playwright test tests/webgpu-uniform-buffers.spec.ts --project=chromium
 *
 * The post-process tier used to be picked from an estimate ("the full pipeline needs 17") made on the
 * pipeline the scene Frame Graph replaced. Nothing is estimated now: WebGPU boots at `full` on any
 * adapter, and this spec is what holds that. It wraps the device's `createBindGroupLayout` /
 * `createPipelineLayout` / `create*Pipeline`, counts uniform buffers per stage for every pipeline the
 * MEDIUM, LOW and HIGH graphs create, and fails on a count over the limit, an uncaptured error, a GLSL
 * translator fetch or a frame that presents nothing. The second test forces an overflow and follows the
 * runtime step-down; the third makes a graph pass itself unbuildable and checks the scene survives it.
 */

/** The WebGPU default for `maxUniformBuffersPerShaderStage`. */
const LIMIT = 12

const WEBGPU_ARGS = [
  '--no-sandbox',
  '--enable-unsafe-webgpu',
  '--enable-features=Vulkan',
  // Without it the SwiftShader device is lost as soon as a canvas presents. (And no
  // `--disable-vulkan-surface`, as other WebGPU specs have: the presented frame reads back black with it.)
  '--use-vulkan=swiftshader',
  '--use-webgpu-adapter=swiftshader',
  '--use-angle=swiftshader',
]

const TRANSLATOR_REQUEST = /cdn\.babylonjs\.com|glslang|twgsl/i

interface StageCounts {
  vertex: number
  fragment: number
  compute: number
}

interface UniformBufferRecord {
  /** `maxUniformBuffersPerShaderStage` of the device the game got. */
  deviceLimit: number | null
  /** Per pipeline; `null` for a `layout: 'auto'` pipeline, which only the error check covers. */
  pipelines: Array<StageCounts | null>
  /** Per pipeline layout. */
  layouts: StageCounts[]
  errors: string[]
  /** Every uncaptured error, including those past the cap on `errors`. */
  errorCount: number
}

/** `GameRenderer.postProcess` and its `_isSwiftShader` flag are private, plain properties at runtime. */
type SwiftShaderProbe = { postProcess: { _isSwiftShader: boolean } }

type ProbeWindow = BootedGameWindow & {
  __uniformBuffers?: UniformBufferRecord
  __frames?: number
  bootstrapGpuProbe?: { postProcessTier: string | null; maxUniformBuffersPerShaderStage: number | null }
  bootstrapGpuDegrades?: Array<{ path: string; detail?: string }>
}

/** Runs in the page before the game: records bindings and errors, and clamps the device to `limit`. */
function instrument(limit: number): void {
  const record: UniformBufferRecord = { deviceLimit: null, pipelines: [], layouts: [], errors: [], errorCount: 0 }
  ;(window as ProbeWindow).__uniformBuffers = record
  if (typeof GPUDevice === 'undefined') return

  const bindGroupLayouts = new WeakMap<GPUBindGroupLayout, StageCounts>()
  const pipelineLayouts = new WeakMap<GPUPipelineLayout, StageCounts>()
  type Method = (this: unknown, descriptor: never) => unknown
  const wrap = (name: string, after: (descriptor: never, result: never) => void) => {
    const proto = GPUDevice.prototype as unknown as Record<string, Method>
    const original = proto[name]!
    proto[name] = function (descriptor) {
      const result = original.call(this, descriptor)
      after(descriptor, result as never)
      return result
    }
  }

  wrap('createBindGroupLayout', (descriptor: GPUBindGroupLayoutDescriptor, layout: GPUBindGroupLayout) => {
    const counts = { vertex: 0, fragment: 0, compute: 0 }
    for (const entry of descriptor.entries) {
      if (!entry.buffer || (entry.buffer.type ?? 'uniform') !== 'uniform') continue
      // GPUShaderStage bits: VERTEX 1, FRAGMENT 2, COMPUTE 4.
      if (entry.visibility & 1) counts.vertex++
      if (entry.visibility & 2) counts.fragment++
      if (entry.visibility & 4) counts.compute++
    }
    bindGroupLayouts.set(layout, counts)
  })
  wrap('createPipelineLayout', (descriptor: GPUPipelineLayoutDescriptor, layout: GPUPipelineLayout) => {
    const total = { vertex: 0, fragment: 0, compute: 0 }
    for (const group of descriptor.bindGroupLayouts) {
      const counts = group ? bindGroupLayouts.get(group) : undefined
      total.vertex += counts?.vertex ?? 0
      total.fragment += counts?.fragment ?? 0
      total.compute += counts?.compute ?? 0
    }
    pipelineLayouts.set(layout, total)
    record.layouts.push(total)
  })
  for (const name of ['createRenderPipeline', 'createRenderPipelineAsync', 'createComputePipeline', 'createComputePipelineAsync']) {
    wrap(name, (descriptor: GPURenderPipelineDescriptor) => {
      const layout = descriptor.layout
      record.pipelines.push(layout === 'auto' ? null : (pipelineLayouts.get(layout) ?? null))
    })
  }

  const requestDevice = GPUAdapter.prototype.requestDevice
  GPUAdapter.prototype.requestDevice = async function (descriptor) {
    const requiredLimits = { ...descriptor?.requiredLimits, maxUniformBuffersPerShaderStage: limit }
    const device = await requestDevice.call(this, { ...descriptor, requiredLimits })
    record.deviceLimit = device.limits.maxUniformBuffersPerShaderStage
    device.addEventListener('uncapturederror', (event) => {
      record.errorCount++
      if (record.errors.length < 50) record.errors.push(event.error.message.slice(0, 500))
    })
    return device
  }
}

/**
 * Runs in the page before the game: every full-screen pipeline whose fragment shader contains `marker`
 * is given a layout with one uniform buffer more than `limit`, so it cannot be built. Unlike a stray
 * bad layout, the graph then draws with the broken pipeline every frame.
 */
function breakPass({ marker, limit }: { marker: string; limit: number }): void {
  if (typeof GPUDevice === 'undefined') return
  const sources = new WeakMap<GPUShaderModule, string>()
  const createShaderModule = GPUDevice.prototype.createShaderModule
  GPUDevice.prototype.createShaderModule = function (descriptor) {
    const module = createShaderModule.call(this, descriptor)
    sources.set(module, descriptor.code)
    return module
  }
  const createRenderPipeline = GPUDevice.prototype.createRenderPipeline
  GPUDevice.prototype.createRenderPipeline = function (descriptor) {
    const source = descriptor.fragment ? (sources.get(descriptor.fragment.module) ?? '') : ''
    // Scene materials carry `vPositionW`; only the full-screen passes are meant.
    if (!source.includes(marker) || source.includes('vPositionW')) return createRenderPipeline.call(this, descriptor)
    const tooMany = this.createBindGroupLayout({
      entries: Array.from({ length: limit + 1 }, (_, binding) => ({ binding, visibility: 2, buffer: {} })),
    })
    return createRenderPipeline.call(this, { ...descriptor, layout: this.createPipelineLayout({ bindGroupLayouts: [tooMany] }) })
  }
}

/** The brightest colour texel of one of the scene's environment textures (face 0, mip 0). */
function brightestTexel(page: Page, name: 'environmentBRDFTexture' | 'environmentTexture'): Promise<number> {
  return page.evaluate(async (property) => {
    const data = (await (window as ProbeWindow).game!.scene[property]!.readPixels(0, 0)) as Float32Array
    let max = 0
    for (let i = 0; i < data.length; i++) if (i % 4 !== 3) max = Math.max(max, data[i]!)
    return max
  }, name)
}

/** Resolve once no build is pending and the graph has a generation (or the plan has no node at all). */
async function settled(page: Page): Promise<void> {
  await page.waitForFunction(
    () => {
      const r = (window as ProbeWindow).game?.renderer.getSceneGraphInfo()
      if (!r || r.pending) return false
      return r.plan !== null && (r.plan.nodes.length === 0 || r.graph !== null)
    },
    undefined,
    { timeout: 180_000 },
  )
}

/** Wait until `count` more frames have rendered, so every pipeline of what is on screen exists. */
async function renderFrames(page: Page, count: number): Promise<void> {
  const from = await page.evaluate(() => (window as ProbeWindow).__frames ?? 0)
  await page.waitForFunction((target) => ((window as ProbeWindow).__frames ?? 0) >= target, from + count, {
    timeout: 240_000,
  })
}

async function bootAndStart(page: Page): Promise<void> {
  await page.addInitScript(instrument, LIMIT)
  await page.goto('/?renderer=webgpu&noopt=1')
  await page.waitForFunction(() => !!(window as ProbeWindow).game?.ready, undefined, { timeout: 180_000 })
  await page.evaluate(() => {
    const w = window as ProbeWindow
    // The one-shot sustained-jank handler would drop the tier under a slow software run.
    w.game!.performanceMonitor.setOnSustainedJank(null)
    w.__frames = 0
    w.game!.scene.onAfterRenderObservable.add(() => { w.__frames = (w.__frames ?? 0) + 1 })
  })
  await settled(page)
  await page.locator('#start-btn').click()
  await page.waitForFunction(() => (window as ProbeWindow).game?.stateManager.isPlaying() === true, undefined, {
    timeout: 60_000,
  })
}

async function applyTier(page: Page, tier: 'low' | 'medium' | 'high'): Promise<void> {
  await page.evaluate((t) => {
    const game = (window as ProbeWindow).game!
    // Lift the software-rasteriser gate (as scene-frame-graph.spec.ts does) so HIGH builds its own nodes.
    ;(game.renderer as unknown as SwiftShaderProbe).postProcess._isSwiftShader = false
    game.renderer.applyQualityTier(t as QualityTier)
  }, tier)
  await settled(page)
  await renderFrames(page, 4)
}

function read(page: Page) {
  return page.evaluate(() => {
    const w = window as ProbeWindow
    const report = w.game!.renderer.getSceneGraphInfo()
    const record = w.__uniformBuffers!
    return {
      record,
      error: report.error,
      nodes: report.graph?.nodes ?? null,
      tier: w.bootstrapGpuProbe?.postProcessTier,
      degrades: (w.bootstrapGpuDegrades ?? []).filter((d) => d.path === 'postprocess-tier-runtime').map((d) => d.detail!),
      degraded: w.game!.postProcessDegraded,
    }
  })
}

const max = (counts: Array<StageCounts | null>, stage: keyof StageCounts) =>
  Math.max(0, ...counts.map((c) => c?.[stage] ?? 0))

const NODES = {
  low: ['scene:render', 'scene:bloom', 'scene:imageProcessing', 'scene:fxaa'],
  medium: ['scene:render', 'scene:bloom', 'scene:imageProcessing', 'scene:sharpen'],
  high: [
    'scene:render',
    'scene:geometryClear',
    'scene:geometry',
    'scene:ssao',
    'scene:ssr',
    'scene:motionBlur',
    'scene:bloom',
    'scene:imageProcessing',
    'scene:sharpen',
  ],
}

test.describe(`WebGPU with ${LIMIT} uniform buffers per stage (opt-in)`, () => {
  test.skip(process.env.WEBGPU_CI !== '1', 'set WEBGPU_CI=1 to measure the WebGPU pipelines')
  test.setTimeout(900_000)

  async function withPage(baseURL: string | undefined, run: (page: Page) => Promise<void>): Promise<void> {
    const browser = await chromium.launch({
      executablePath: process.env.PW_CHROMIUM_PATH || undefined,
      args: WEBGPU_ARGS,
    })
    try {
      await run(await browser.newPage({ baseURL, viewport: { width: 480, height: 270 } }))
    } finally {
      await browser.close()
    }
  }

  test('MEDIUM, LOW and HIGH boot at tier full and every pipeline fits', async ({ baseURL }) => {
    await withPage(baseURL, async (page) => {
      const requests: string[] = []
      page.on('request', (request) => requests.push(request.url()))
      // Babylon warns when a mesh has more lights than fit and drops the rest; the light plan (#657)
      // leaves nothing to drop.
      const droppedLights: string[] = []
      page.on('console', (message) => {
        if (/simultaneous lights/i.test(message.text())) droppedLights.push(message.text())
      })
      await bootAndStart(page)

      // LOW again after HIGH: the scene target goes from 4x MSAA back to 1x, which has to reallocate.
      let pipelines = 0
      for (const tier of ['medium', 'low', 'high', 'low'] as const) {
        await applyTier(page, tier)
        const state = await read(page)
        expect(state.record.deviceLimit, 'the device is clamped').toBe(LIMIT)
        expect(state.error, state.error ?? '').toBeNull()
        expect(state.nodes, `${tier} nodes`).toEqual(NODES[tier])
        expect(state.tier, `${tier} tier`).toBe('full')
        expect(state.degraded, `${tier} degraded`).toBe(false)
        expect(state.degrades).toEqual([])
        expect(state.record.errors, `${tier} WebGPU errors`).toEqual([])
        for (const stage of ['vertex', 'fragment', 'compute'] as const) {
          expect(max(state.record.pipelines, stage), `${tier} ${stage} buffers in a pipeline`).toBeLessThanOrEqual(LIMIT)
          expect(max(state.record.layouts, stage), `${tier} ${stage} buffers in a layout`).toBeLessThanOrEqual(LIMIT)
        }
        if (tier === 'high') {
          expect(state.record.pipelines.length, 'HIGH built pipelines of its own').toBeGreaterThan(pipelines)
        }
        pipelines = state.record.pipelines.length
        expect(await presentedMean(page), `${tier} frame`).toBeGreaterThan(DRAWN)
      }

      // The count is real: the lit materials use most of the limit.
      const { record } = await read(page)
      expect(max(record.pipelines, 'fragment')).toBeGreaterThan(4)
      expect(droppedLights).toEqual([])
      expect(requests.filter((url) => TRANSLATOR_REQUEST.test(url)), 'every node compiled as WGSL').toEqual([])
    })
  })

  test('a forced overflow steps down one level at a time, each in the degrade ring buffer', async ({ baseURL }) => {
    await withPage(baseURL, async (page) => {
      await bootAndStart(page)
      await applyTier(page, 'high')

      /** A real validation error on the game's device: one uniform buffer more than it has. */
      const overflow = () =>
        page.evaluate((limit) => {
          const device = ((window as ProbeWindow).game!.engine as unknown as { _device: GPUDevice })._device
          device.createBindGroupLayout({
            entries: Array.from({ length: limit + 1 }, (_, binding) => ({
              binding,
              visibility: 2, // GPUShaderStage.FRAGMENT
              buffer: {},
            })),
          })
        }, LIMIT)

      const expected = [
        { tier: 'conservative', step: 'full \u2192 conservative', nodes: NODES.medium },
        { tier: 'bloom-only', step: 'conservative \u2192 bloom-only', nodes: ['scene:render', 'scene:bloom'] },
        { tier: 'none', step: 'bloom-only \u2192 none', nodes: null },
      ]
      for (const [i, { tier, step, nodes }] of expected.entries()) {
        await overflow()
        await page.waitForFunction(
          (t) => (window as ProbeWindow).bootstrapGpuProbe?.postProcessTier === t,
          tier,
          { timeout: 60_000 },
        )
        await settled(page)
        // Past the hold (OVERFLOW_SETTLE_FRAMES = 30), so the next overflow is a new failure.
        await renderFrames(page, 35)
        const state = await read(page)
        expect(state.nodes, tier).toEqual(nodes)
        expect(state.degrades.map((d) => d.split(':')[0])).toEqual(expected.slice(0, i + 1).map((e) => e.step))
        expect(state.degrades[i]).toContain(step)
        expect(state.degraded).toBe(true)
        // Only the forced errors: the graph left after the step is valid.
        expect(state.record.errors.filter((e) => !/uniform buffers/.test(e)), `${tier} WebGPU errors`).toEqual([])
        expect(state.record.errors).toHaveLength(i + 1)
        expect(await presentedMean(page), `${tier} frame`).toBeGreaterThan(DRAWN)
      }

      const output = await page.evaluate(() => (window as ProbeWindow).game!.tableCam.outputRenderTarget)
      expect(output, 'tier none: the camera renders straight to the canvas').toBeNull()
    })
  })

  test('a pass that cannot be built at boot costs the post-processing, not the scene', async ({ baseURL }) => {
    await withPage(baseURL, async (page) => {
      // The bloom merge is in every tier above `none`, so this walks the whole ladder from the first frame.
      await page.addInitScript(breakPass, { marker: 'uniforms.bloomWeight', limit: LIMIT })
      await bootAndStart(page)
      await page.waitForFunction(() => (window as ProbeWindow).bootstrapGpuProbe?.postProcessTier === 'none', undefined, {
        timeout: 240_000,
      })
      await settled(page)
      await renderFrames(page, 35)
      const state = await read(page)
      expect(state.degrades.map((d) => d.split(':')[0])).toEqual([
        'full \u2192 conservative',
        'conservative \u2192 bloom-only',
        'bloom-only \u2192 none',
      ])
      await renderFrames(page, 10)
      expect((await read(page)).record.errorCount, 'no errors once the pass is gone').toBe(state.record.errorCount)

      // Babylon decodes these once, on the GPU, during the frames the broken pass was spoiling. Black
      // here means their command buffer was thrown away with the graph's, and the table stays unlit.
      expect(await brightestTexel(page, 'environmentBRDFTexture')).toBeGreaterThan(0)
      expect(await brightestTexel(page, 'environmentTexture')).toBeGreaterThan(0)
      expect(await presentedMean(page)).toBeGreaterThan(DRAWN)
    })
  })
})
