// @vitest-environment happy-dom
/**
 * Replay world fingerprint + frame-0 snapshot gate (#422), without a bundle.
 * The compiled-bundle round trip lives in tests/replay-snapshot-wasm.test.ts.
 */

import { FEEDER_TUNABLES } from '../src/config/feeders'
import { describe, expect, it, vi } from 'vitest'
import { ReplayRecorder } from '../src/replay/replay-recorder'
import { ReplayRunner } from '../src/replay/replay-runner'
import {
  applyReplaySnapshot,
  captureReplayFingerprint,
  decodeSnapshotBase64,
  encodeSnapshotBase64,
  feederTunablesHash,
  NO_SNAPSHOT_ENGINE,
  pinFieldOccupancyHash,
  planReplayIdRemap,
  readSnapshotHeader,
  REPLAY_DIVERGENCE_ATTRIBUTE,
  REPLAY_DIVERGENCE_TOAST_ID,
  showReplayDivergenceToast,
  type ReplayWorldFingerprint,
} from '../src/replay/replay-snapshot'
import { WASM_SNAPSHOT_VERSION, WasmSnapshotStatus } from '../src/wasm/wasm-types'
import { pachinkoPinFieldSpec } from '../src/objects/pachinko-pin-field'
import { generateTableLayout } from '../src/cascade/daily-cascade-layout'
import { fakeSnapshot } from './helpers/fake-snapshot'

const HASH = '00c0ffee12345678'
const blob = fakeSnapshot({ hashHi: 0x00c0ffee, hashLo: 0x12345678, ids: [0, 1, 3] })

function engine(hash: string | null, status: WasmSnapshotStatus = WasmSnapshotStatus.Ok) {
  return { restoreSnapshot: vi.fn(() => status), getStaticContentHash: vi.fn(() => hash) }
}

function fingerprint(extra: Partial<ReplayWorldFingerprint> = {}): ReplayWorldFingerprint {
  return {
    snapshotVersion: WASM_SNAPSHOT_VERSION,
    staticHash: HASH,
    feederTunablesHash: feederTunablesHash(),
    initialSnapshot: encodeSnapshotBase64(blob),
    ...extra,
  }
}

describe('snapshot blob header', () => {
  it('reads version, static hash (hi‖lo hex, as the C++ getter prints it) and body ids', () => {
    expect(readSnapshotHeader(blob)).toEqual({ version: WASM_SNAPSHOT_VERSION, staticHash: HASH, bodyIds: [0, 1, 3] })
  })

  it('rejects other versions, bad magic and truncation', () => {
    expect(readSnapshotHeader(fakeSnapshot({ hashHi: 1, hashLo: 2, ids: [0], version: WASM_SNAPSHOT_VERSION + 1 }))).toBeNull()
    const bad = blob.slice()
    bad[0] ^= 0xff
    expect(readSnapshotHeader(bad)).toBeNull()
    expect(readSnapshotHeader(blob.subarray(0, blob.length - 4))).toBeNull()
    expect(readSnapshotHeader(new Uint8Array(3))).toBeNull()
  })

  it('base64 round-trips bytes exactly', () => {
    const big = new Uint8Array(100_000).map((_, i) => (i * 131) & 0xff)
    expect(decodeSnapshotBase64(encodeSnapshotBase64(big))).toEqual(big)
    expect(decodeSnapshotBase64('%%%')).toBeNull()
  })
})

describe('applyReplaySnapshot', () => {
  it('restores when table, tunables and body ids all match', () => {
    const e = engine(HASH)
    expect(applyReplaySnapshot(e, [3, 0, 1], fingerprint())).toEqual({ outcome: 'restored', status: 0, message: null })
    expect(e.restoreSnapshot).toHaveBeenCalledWith(blob)
  })

  it('refuses a different table without touching the world', () => {
    const e = engine('ffffffffffffffff')
    const res = applyReplaySnapshot(e, [0, 1, 3], fingerprint())
    expect(res.outcome).toBe('table-mismatch')
    expect(res.status).toBe(WasmSnapshotStatus.StaticMismatch)
    expect(res.message).toMatch(/table differs/)
    expect(e.restoreSnapshot).not.toHaveBeenCalled()
  })

  it('reports a native StaticMismatch as a table mismatch too', () => {
    const res = applyReplaySnapshot(engine(HASH, WasmSnapshotStatus.StaticMismatch), [0, 1, 3], fingerprint())
    expect(res.outcome).toBe('table-mismatch')
  })

  it('will not alias bodies when the live id layout differs', () => {
    const e = engine(HASH)
    expect(applyReplaySnapshot(e, [0, 1, 7], fingerprint()).outcome).toBe('id-layout')
    expect(e.restoreSnapshot).not.toHaveBeenCalled()
  })

  it('hashes the feeder tuning that moves a ball, not how a feeder looks (#670)', () => {
    const now = feederTunablesHash()
    const magSpin = FEEDER_TUNABLES['mag-spin']
    const loom = FEEDER_TUNABLES['nano-loom']
    const withAnimation = { ...magSpin, animation: { ...magSpin.animation, ringSpeedSpin: 99 } }
    expect(feederTunablesHash({ ...FEEDER_TUNABLES, 'mag-spin': withAnimation })).toBe(now)
    expect(feederTunablesHash({ ...FEEDER_TUNABLES, 'mag-spin': { ...magSpin, animation: undefined } })).toBe(now)
    expect(feederTunablesHash(Object.fromEntries(Object.entries(FEEDER_TUNABLES).reverse()))).toBe(now)

    expect(feederTunablesHash({ ...FEEDER_TUNABLES, 'mag-spin': { ...magSpin, releaseForce: 26 } })).not.toBe(now)
    const moved = { ...loom, loomPosition: { ...loom.loomPosition, x: -12.9 } }
    expect(feederTunablesHash({ ...FEEDER_TUNABLES, 'nano-loom': moved })).not.toBe(now)
  })

  it('keeps every feeder number that moves a ball out of `animation`', () => {
    for (const tunables of Object.values(FEEDER_TUNABLES)) {
      for (const sim of ['idleSweepScale', 'liftTopYOffset', 'weaveExitMarginY']) {
        expect(tunables.animation).not.toHaveProperty(sim)
      }
    }
  })

  // When the tuning changes on purpose, tapes from before #670 stop matching: delete this test and
  // LEGACY_TUNABLES_HASHES together.
  it.each(['98bf211f', 'd73bbf60'])('still plays a tape stamped %s, from before the hash was split', (old) => {
    expect(applyReplaySnapshot(engine(HASH), [0, 1, 3], fingerprint({ feederTunablesHash: old })).outcome).toBe('restored')
  })

  it('flags changed feeder tuning, unsupported engines and corrupt blobs', () => {
    expect(applyReplaySnapshot(engine(HASH), [0, 1, 3], fingerprint({ feederTunablesHash: 'deadbeef' })).outcome)
      .toBe('tunables-mismatch')
    expect(applyReplaySnapshot(engine(null, WasmSnapshotStatus.Unsupported), [0, 1, 3], fingerprint()).outcome).toBe('unsupported')
    expect(applyReplaySnapshot(engine(HASH), [0, 1, 3], fingerprint({ initialSnapshot: 'AAAA' })).outcome).toBe('invalid')
    expect(applyReplaySnapshot(engine(HASH, WasmSnapshotStatus.Corrupt), [0, 1, 3], fingerprint()).outcome).toBe('invalid')
  })

  it('with no live hash yet (worker client) defers the table check to the C++ restore', () => {
    expect(applyReplaySnapshot(engine(null), [0, 1, 3], fingerprint()).outcome).toBe('restored')
    expect(applyReplaySnapshot(engine(null, WasmSnapshotStatus.StaticMismatch), [0, 1, 3], fingerprint()).outcome)
      .toBe('table-mismatch')
  })

  it('reports an async (worker) restore as provisionally restored, then settles with the status', async () => {
    const ok = applyReplaySnapshot(
      { restoreSnapshot: vi.fn(() => Promise.resolve(WasmSnapshotStatus.Ok)), getStaticContentHash: () => null },
      [0, 1, 3], fingerprint(),
    )
    expect(ok.outcome).toBe('restored')
    expect(ok.status).toBeNull()
    await expect(ok.settled).resolves.toEqual({ outcome: 'restored', status: 0, message: null })

    const refused = applyReplaySnapshot(
      { restoreSnapshot: vi.fn(() => Promise.resolve(WasmSnapshotStatus.StaticMismatch)), getStaticContentHash: () => null },
      [0, 1, 3], fingerprint(),
    )
    await expect(refused.settled).resolves.toMatchObject({ outcome: 'table-mismatch', status: WasmSnapshotStatus.StaticMismatch })
  })

  it('treats a replay without a snapshot as tape-only, silently', () => {
    const res = applyReplaySnapshot(engine(HASH), [], { staticHash: HASH })
    expect(res).toEqual({ outcome: 'no-snapshot', status: null, message: null })
  })
})

describe('spectate id remap (#441)', () => {
  const recordedBlob = fakeSnapshot({
    hashHi: 0x00c0ffee, hashLo: 0x12345678, ids: [0, 1, 3],
    hinges: [{ id: 0, bodyId: 0 }, { id: 1, bodyId: 1 }],
  })
  const fp = fingerprint({ initialSnapshot: encodeSnapshotBase64(recordedBlob) })
  // A spectator whose earlier games used up ids: flippers 5/6 on hinges 2/3, ball 9.
  const live = { bodyIds: [9, 5, 6], hinges: [{ id: 3, bodyId: 6 }, { id: 2, bodyId: 5 }] }

  it('pairs hinges (and their bodies) in id order, then the remaining bodies', () => {
    expect(planReplayIdRemap(live, { bodyIds: [0, 1, 3], hinges: [{ id: 0, bodyId: 0 }, { id: 1, bodyId: 1 }] })).toEqual({
      bodies: new Map([[5, 0], [6, 1], [9, 3]]),
      hinges: new Map([[2, 0], [3, 1]]),
    })
  })

  it('restores and moves the TS links onto the recorded ids instead of refusing', () => {
    const e = engine(HASH)
    const onRemap = vi.fn()
    const res = applyReplaySnapshot(e, live, fp, onRemap)
    expect(res).toMatchObject({ outcome: 'restored', remapped: true, message: null })
    expect(e.restoreSnapshot).toHaveBeenCalledTimes(1)
    expect(onRemap).toHaveBeenCalledWith({ bodies: new Map([[5, 0], [6, 1], [9, 3]]), hinges: new Map([[2, 0], [3, 1]]) })
  })

  it('still refuses when a role has a different count (a different ball layout)', () => {
    const e = engine(HASH)
    const onRemap = vi.fn()
    const extraBall = { bodyIds: [9, 10, 5, 6], hinges: live.hinges }
    expect(applyReplaySnapshot(e, extraBall, fp, onRemap).outcome).toBe('id-layout')
    const oneFlipper = { bodyIds: [9, 5, 6], hinges: [{ id: 2, bodyId: 5 }] }
    expect(applyReplaySnapshot(e, oneFlipper, fp, onRemap).outcome).toBe('id-layout')
    expect(e.restoreSnapshot).not.toHaveBeenCalled()
    expect(onRemap).not.toHaveBeenCalled()
  })

  it('a Rapier / mirror session reports unsupported, not id-layout, so the input tape still plays', () => {
    const onRemap = vi.fn()
    // No C++ bodies or hinges on that side: an id comparison could only fail.
    const rapier = { bodyIds: [], hinges: [] }
    expect(applyReplaySnapshot(NO_SNAPSHOT_ENGINE, rapier, fp, onRemap).outcome).toBe('unsupported')
    expect(onRemap).not.toHaveBeenCalled()
  })

  it('a table mismatch is still a table mismatch, not a remap', () => {
    const onRemap = vi.fn()
    expect(applyReplaySnapshot(engine('ffffffffffffffff'), live, fp, onRemap).outcome).toBe('table-mismatch')
    expect(onRemap).not.toHaveBeenCalled()
  })

  it('identical ids restore without a remap', () => {
    const onRemap = vi.fn()
    const same = { bodyIds: [0, 1, 3], hinges: [{ id: 0, bodyId: 0 }, { id: 1, bodyId: 1 }] }
    const res = applyReplaySnapshot(engine(HASH), same, fp, onRemap)
    expect(res.outcome).toBe('restored')
    expect(res.remapped).toBeUndefined()
    expect(onRemap).not.toHaveBeenCalled()
  })

  it('worker restore: links move at once, and move back when the restore is refused', async () => {
    const onRemap = vi.fn()
    const e = { restoreSnapshot: vi.fn(() => Promise.resolve(WasmSnapshotStatus.StaticMismatch)), getStaticContentHash: () => null }
    const res = applyReplaySnapshot(e, live, fp, onRemap)
    expect(res.outcome).toBe('restored')
    expect(onRemap).toHaveBeenCalledTimes(1)
    await expect(res.settled).resolves.toMatchObject({ outcome: 'table-mismatch' })
    expect(onRemap).toHaveBeenLastCalledWith({ bodies: new Map([[0, 5], [1, 6], [3, 9]]), hinges: new Map([[0, 2], [1, 3]]) })
  })
})

describe('recording and playback carry the fingerprint', () => {
  const meta = {
    version: 2, buildId: 't', mapId: 'neon-helix', seed: 1, physicsEngine: 'wasm-worker' as const,
    renderer: 'webgl2' as const, createdAt: '2026-10-01T00:00:00.000Z',
  }

  it('merges a worker (async) fingerprint when it lands, and only into its own recording', async () => {
    const recorder = new ReplayRecorder()
    recorder.start(meta)
    const e = { serializeSnapshot: vi.fn(() => Promise.resolve(blob)), getStaticContentHash: vi.fn(() => HASH) }
    const fp = captureReplayFingerprint(e, null)
    recorder.attachWorldFingerprint(fp)
    expect(recorder.hasWorldFingerprint()).toBe(true)
    await fp
    expect(recorder.getMetadata()).toMatchObject({ staticHash: HASH, initialSnapshot: encodeSnapshotBase64(blob) })

    // A late fingerprint from the previous recording must not land on the next one.
    let resolveLate!: (b: Uint8Array) => void
    const late = captureReplayFingerprint(
      { serializeSnapshot: () => new Promise<Uint8Array>((r) => { resolveLate = r }), getStaticContentHash: () => HASH }, null,
    )
    recorder.start(meta)
    recorder.attachWorldFingerprint(late)
    recorder.start(meta)
    resolveLate(blob)
    await late
    expect(recorder.getMetadata()?.initialSnapshot).toBeUndefined()
  })

  it('captures once, survives JSON, and the runner hands it back exactly once', () => {
    const recorder = new ReplayRecorder()
    recorder.start({
      version: 1, buildId: 't', mapId: 'neon-helix', seed: 12345, physicsEngine: 'wasm-owner',
      renderer: 'webgl2', createdAt: '2026-09-25T00:00:00.000Z',
    })
    const e = { serializeSnapshot: vi.fn(() => blob), getStaticContentHash: vi.fn(() => HASH) }
    recorder.attachWorldFingerprint(captureReplayFingerprint(e, null))
    recorder.attachWorldFingerprint({ staticHash: 'later' })
    expect(recorder.hasWorldFingerprint()).toBe(true)
    recorder.recordFrame({ flipperLeft: true, flipperRight: null, plungerCharge: null, plunger: false, nudge: null, timestamp: 0 })
    const payload = ReplayRecorder.fromJSON(ReplayRecorder.toJSON(recorder.stop(500)!))

    expect(payload).toMatchObject({
      physicsEngine: 'wasm-owner',
      snapshotVersion: WASM_SNAPSHOT_VERSION,
      staticHash: HASH,
      pinFieldOccupancy: null,
      feederTunablesHash: feederTunablesHash(),
    })
    expect(decodeSnapshotBase64(payload.initialSnapshot!)).toEqual(blob)

    const runner = new ReplayRunner()
    runner.load(payload)
    expect(runner.takeSnapshotCheck()?.initialSnapshot).toBe(payload.initialSnapshot)
    expect(runner.takeSnapshotCheck()).toBeNull()
    runner.reset()
    expect(runner.takeSnapshotCheck()?.staticHash).toBe(HASH)
  })

  it('an engine that cannot snapshot records hashes but no snapshot (version 0)', () => {
    // No engine, nothing to wait for: the fingerprint comes back synchronously.
    const fp = captureReplayFingerprint(null, null) as ReplayWorldFingerprint
    expect(fp).toMatchObject({ snapshotVersion: 0, staticHash: null, initialSnapshot: undefined })
    expect(fp.feederTunablesHash).toBe(feederTunablesHash())
  })

  it('pin-field occupancy hash follows the resolved pins', () => {
    const center = { x: 0, z: 6 }
    const vanilla = pachinkoPinFieldSpec(center, 24, 22)!
    const seeded = generateTableLayout({ seed: 12345, seedId: 'occupancy' })
    const cascade = pachinkoPinFieldSpec(center, 24, 22, seeded.pins, seeded.pinLattice)!
    expect(pinFieldOccupancyHash([vanilla])).toBe(pinFieldOccupancyHash([vanilla]))
    expect(pinFieldOccupancyHash([vanilla])).not.toBe(pinFieldOccupancyHash([cascade]))
    expect(pinFieldOccupancyHash([])).toBeNull()
  })
})

describe('divergence toast', () => {
  it('shows the reason and marks <body> for Playwright; a clean restore shows nothing', () => {
    showReplayDivergenceToast({ outcome: 'restored', status: 0, message: null })
    expect(document.body.getAttribute(REPLAY_DIVERGENCE_ATTRIBUTE)).toBe('restored')
    expect(document.getElementById(REPLAY_DIVERGENCE_TOAST_ID)).toBeNull()

    const res = applyReplaySnapshot(engine('ffffffffffffffff'), [0, 1, 3], fingerprint())
    showReplayDivergenceToast(res)
    expect(document.body.getAttribute(REPLAY_DIVERGENCE_ATTRIBUTE)).toBe('table-mismatch')
    expect(document.getElementById(REPLAY_DIVERGENCE_TOAST_ID)?.textContent).toMatch(/table differs/)
  })
})
