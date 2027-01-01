/**
 * A machine's playfield (#658 Slice 1): the schema, what of it is a run's rules — so the geometry
 * names the leaderboard and travels in the tape — and the colliders the headless table authors.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { getDailyCascadeState, resetDailyCascadeState } from '../src/cascade/daily-cascade-state'
import type { PhysicsBody } from '../src/core/physics-api'
import { quatFromEulerAngles } from '../src/core/pose-math'
import { applyMachineOnStart, resolveRunRules, resolveRunStart, type MachineStartTable } from '../src/game/run-start'
import { SHARE_LINK_MAX_BYTES, decodeMachineShare, encodeMachineShare } from '../src/machine/machine-share'
import { VANILLA_RULES_HASH, runRulesOf } from '../src/rules'
import { rulesHash } from '../src/rules/rules-digest'
import { validateMachine, type MachineDescriptor } from '../src/schemas/machine'
import { PLAYFIELD_LIMITS, type Playfield, type PlayfieldElement } from '../src/schemas/playfield'
import { RunRulesSchema, defaultMachineRules } from '../src/schemas/rules'
import { parseWith } from '../src/schemas/schema-kit'
import { HeadlessTable } from '../src/sim/headless-table'
import { DEFAULT_MAGNET } from '../src/table/magnet-bank'
import { playfieldBumpers, playfieldFeeders, playfieldPins, runPlayfieldOf, wallPose } from '../src/table/playfield'
import { VANILLA_BUMPERS } from '../src/table/table-colliders'
import { WASM_PHYSICS_API as api } from '../src/wasm/wasm-physics-api'
import { WasmTableWorld } from '../src/wasm/wasm-table-world'
import type { WasmBody } from '../src/wasm/wasm-body'
import { asSimEngine, makeFakeWasmEngine } from './helpers/fake-wasm-engine'

const root = join(import.meta.dirname, '..')
const lab = JSON.parse(readFileSync(join(root, 'tests/fixtures/machines/playfield-lab.json'), 'utf8')) as MachineDescriptor
const labPlayfield = lab.playfield!

const bumper = (over: Partial<Extract<PlayfieldElement, { kind: 'bumper' }>> = {}): PlayfieldElement => ({ kind: 'bumper', x: 1, z: 5, ...over })
const wall = (from: [number, number], to: [number, number]): PlayfieldElement => ({
  kind: 'wall', from: { x: from[0], z: from[1] }, to: { x: to[0], z: to[1] },
})
type TargetElement = Extract<PlayfieldElement, { kind: 'target' }>
const target = (over: Partial<TargetElement> = {}): TargetElement => ({ kind: 'target', from: { x: -1, z: 8 }, to: { x: 1, z: 8 }, ...over })
const magnet = (over: Partial<Extract<PlayfieldElement, { kind: 'magnet' }>> = {}): PlayfieldElement => ({ kind: 'magnet', x: 0, z: 5, id: 'm', ...over })
const hashOf = (playfield?: Playfield): string => rulesHash(runRulesOf({ rules: defaultMachineRules(), playfield }))

afterEach(() => resetDailyCascadeState())

describe('the playfield schema', () => {
  const errorsFor = (playfield: unknown, over: object = {}): string[] => {
    const result = validateMachine({ ...lab, ...over, playfield })
    return result.ok ? [] : result.errors.map((e) => `${e.path}: ${e.message}`)
  }

  it('accepts the fixture machine, an empty playfield and every limit', () => {
    expect(errorsFor(labPlayfield)).toEqual([])
    expect(errorsFor({ elements: [] })).toEqual([])
    const { bumper: b, elements } = PLAYFIELD_LIMITS
    expect(errorsFor({ omit: ['bumpers', 'pins'], elements: Array.from({ length: elements }, () => bumper({ x: b.x.max, z: b.z.min, scale: b.scale.max })) })).toEqual([])
  })

  it('rejects what is off the table, in the launch lane, unknown or too short, with its path', () => {
    expect(errorsFor({ elements: [bumper({ x: 10.5 })] })[0]).toMatch(/^playfield\.elements\[0\]\.x:/)
    expect(errorsFor({ elements: [bumper({ z: -7 })] })[0]).toMatch(/^playfield\.elements\[0\]\.z:/)
    expect(errorsFor({ elements: [bumper(), wall([0, 5], [9.5, 5])] })[0]).toMatch(/^playfield\.elements\[1\]\.to\.x:/)
    expect(errorsFor({ elements: [wall([0, 5], [0.1, 5])] })).toEqual(['playfield.elements[0].to: a wall is at least 0.5 long'])
    expect(errorsFor({ elements: [{ kind: 'spring', x: 0, z: 0 }] })[0]).toMatch(/kind/)
    expect(errorsFor({ elements: [{ ...bumper(), y: 1 }] })).toEqual(['playfield.elements[0].y: unknown field'])
    expect(errorsFor({ elements: [], omit: ['flippers'] })[0]).toMatch(/^playfield\.omit\[0\]: must be one of bumpers \| pins \| magSpin/)
    expect(errorsFor({ elements: Array.from({ length: PLAYFIELD_LIMITS.elements + 1 }, () => bumper()) })).toEqual([`playfield.elements: at most ${PLAYFIELD_LIMITS.elements} elements`])
  })

  it('takes targets, alone or in a named bank, and says what is wrong with a bad one', () => {
    const { target: t } = PLAYFIELD_LIMITS
    expect(errorsFor({ elements: [target(), target({ id: 'fire-f', bank: 'fire', color: '#ff5a1f' }), target({ bank: 'fire' })] })).toEqual([])
    expect(errorsFor({ elements: [target({ from: { x: t.x.min, z: t.z.max }, to: { x: t.x.min + t.maxLength, z: t.z.max } })] })).toEqual([])
    const long = `playfield.elements[0].to: a target is ${t.minLength} to ${t.maxLength} long`
    expect(errorsFor({ elements: [target({ to: { x: -0.8, z: 8 } })] })).toEqual([long])
    expect(errorsFor({ elements: [target({ to: { x: 5, z: 8 } })] })).toEqual([long])
    expect(errorsFor({ elements: [target({ to: { x: 9.5, z: 8 } })] })[0]).toMatch(/^playfield\.elements\[0\]\.to\.x:/)
    expect(errorsFor({ elements: [target({ bank: 'Fire Bank' })] })[0]).toMatch(/^playfield\.elements\[0\]\.bank: a name/)
    expect(errorsFor({ elements: [target({ id: 'a' }), target({ id: 'a' })] })).toEqual(['playfield.elements[1].id: duplicate target id "a"'])
    expect(errorsFor({ elements: [target({ id: 'catcher' })] })).toEqual(['playfield.elements[0].id: catcher is the pachinko catcher'])
    expect(errorsFor({ elements: [{ ...target(), points: 5 }] })).toEqual(['playfield.elements[0].points: unknown field'])
  })

  it('takes magnets, which are named, and keeps them out of the launch lane', () => {
    const { magnet: m } = PLAYFIELD_LIMITS
    expect(errorsFor({ elements: [magnet(), magnet({ id: 'n', x: m.maxReach - m.radius.max, radius: m.radius.max, pull: m.pull.max, holdTicks: m.holdTicks.max, color: '#ff7a00' })] })).toEqual([])
    const reach = `playfield.elements[0].x: x + radius is at most ${m.maxReach}: a magnet does not reach into the launch lane`
    expect(errorsFor({ elements: [magnet({ x: 7 })] })).toEqual([reach]) // the default radius counts
    expect(errorsFor({ elements: [magnet({ x: 7, radius: 1.4 })] })).toEqual([])
    expect(errorsFor({ elements: [magnet(), magnet({ z: 9 })] })).toEqual(['playfield.elements[1].id: duplicate magnet id "m"'])
    // A target and a magnet are named apart: nothing takes one for the other.
    expect(errorsFor({ elements: [magnet(), target({ id: 'm' })] })).toEqual([])
    const { id: _, ...anonymous } = magnet() as Extract<PlayfieldElement, { kind: 'magnet' }>
    expect(errorsFor({ elements: [anonymous] })[0]).toMatch(/^playfield\.elements\[0\]\.id:/)
    expect(errorsFor({ elements: [magnet({ holdTicks: 0 })] })[0]).toMatch(/^playfield\.elements\[0\]\.holdTicks:/)
    expect(errorsFor({ elements: [magnet({ holdTicks: 1.5 })] })[0]).toMatch(/^playfield\.elements\[0\]\.holdTicks:/)
    expect(errorsFor({ elements: [magnet({ pull: 500 })] })[0]).toMatch(/^playfield\.elements\[0\]\.pull:/)
  })

  it('fits in a share link when it is full', async () => {
    const full: Playfield = {
      omit: ['bumpers', 'pins', 'magSpin', 'nanoLoom', 'prismCore', 'gaussCannon', 'quantumTunnel'],
      elements: Array.from({ length: PLAYFIELD_LIMITS.elements }, (_, i) => ({
        kind: 'wall', color: `#${(i * 520_193).toString(16).padStart(6, '0')}`,
        from: { x: -9.123 + i * 0.2137, z: 1.457 + i * 0.311 }, to: { x: 8.391 - i * 0.1931, z: 18.733 - i * 0.2713 },
      })),
    }
    expect(errorsFor(full)).toEqual([])
    const targets: Playfield = {
      ...full,
      elements: full.elements.map((_, i) => ({
        kind: 'target', color: `#${(i * 520_193).toString(16).padStart(6, '0')}`, id: `target-number-${i}-${'x'.repeat(14)}`, bank: `bank-number-${i}-${'y'.repeat(14)}`,
        from: { x: -9.123 + i * 0.4137, z: 1.457 + i * 0.311 }, to: { x: -8.017 + i * 0.4137, z: 1.931 + i * 0.311 },
      })),
    }
    expect(errorsFor(targets)).toEqual([])
    const magnets: Playfield = {
      ...full,
      elements: full.elements.map((_, i) => ({
        kind: 'magnet', x: -8.877 + i * 0.3137, z: -0.457 + i * 0.411, id: `magnet-number-${i}-${'x'.repeat(14)}`,
        radius: 1.113 + i * 0.0137, pull: 10.37 + i * 1.713, holdTicks: 7 * i + 1, color: `#${(i * 520_193).toString(16).padStart(6, '0')}`,
      })),
    }
    expect(errorsFor(magnets)).toEqual([])
    for (const playfield of [full, targets, magnets]) {
      const payload = await encodeMachineShare({ ...lab, playfield })
      expect(payload.length).toBeLessThan(SHARE_LINK_MAX_BYTES)
      expect(await decodeMachineShare(payload)).toMatchObject({ ok: true, descriptor: { playfield } })
    }
  })

  it('a program may only wait for, or reset, a bank the playfield has', () => {
    const withProgram = (handlers: object[], elements: PlayfieldElement[]) =>
      errorsFor({ elements }, { rules: { ...defaultMachineRules(), program: { timers: {}, handlers } } })
    const award = { award: { points: 1, source: 'bank' } }
    const fire = [target({ bank: 'fire' })]
    const good = [{ on: 'bankComplete', id: 'fire', do: [award, { resetBank: 'fire' }] }, { on: 'bankComplete', do: [award] }]
    expect(withProgram(good, fire)).toEqual([])
    expect(withProgram([{ on: 'bankComplete', id: 'ice', do: [{ resetBank: 'ice' }] }], fire)).toEqual([
      'rules.program.handlers[0].id: the playfield has no target bank "ice"',
      'rules.program.handlers[0].do[0].resetBank: the playfield has no target bank "ice"',
    ])
    expect(withProgram([{ on: 'bankComplete', do: [award] }], [target()])).toEqual([
      'rules.program.handlers[0].on: the playfield has no target bank',
    ])
  })

  it('a program may only switch, or hear of, a magnet the playfield has', () => {
    const withProgram = (handlers: object[], elements: PlayfieldElement[]) =>
      errorsFor({ elements }, { rules: { ...defaultMachineRules(), program: { timers: {}, handlers } } })
    const award = { award: { points: 1, source: 'magnet' } }
    const actions = (id: string) => [{ magnetOn: id }, { magnetOff: id }, { magnetPulse: { magnet: id, ticks: 60 } }]
    expect(withProgram([{ on: 'drain', do: actions('m') }, { on: 'magnetCapture', id: 'm', do: [award] }, { on: 'magnetCapture', do: [award] }], [magnet()])).toEqual([])
    const at = 'rules.program.handlers[0]'
    expect(withProgram([{ on: 'magnetCapture', id: 'n', do: actions('n') }], [magnet()])).toEqual([
      `${at}.id: the playfield has no magnet "n"`,
      `${at}.do[0].magnetOn: the playfield has no magnet "n"`,
      `${at}.do[1].magnetOff: the playfield has no magnet "n"`,
      `${at}.do[2].magnetPulse.magnet: the playfield has no magnet "n"`,
    ])
    expect(withProgram([{ on: 'magnetCapture', do: [award] }], [target({ id: 'm' })])).toEqual([`${at}.on: the playfield has no magnet`])
  })

  it('is only for a machine whose table is not seeded', () => {
    expect(errorsFor(labPlayfield, { seedPolicy: 'daily' })[0]).toMatch(/^playfield: a seeded machine/)
  })
})

describe('leaderboard identity: the playfield is part of rulesHash', () => {
  it('no playfield, or one that changes nothing, is today\'s table', () => {
    expect(hashOf()).toBe(VANILLA_RULES_HASH)
    expect(hashOf({ elements: [] })).toBe(VANILLA_RULES_HASH)
    expect(hashOf({ omit: [], elements: [] })).toBe(VANILLA_RULES_HASH)
  })

  it('two tables with the same rules and different geometry never share a hash', () => {
    const tables: Playfield[] = [
      { elements: [bumper()] },
      { elements: [bumper({ x: 1.0001 })] },
      { elements: [bumper({ z: 5.5 })] },
      { elements: [bumper({ scale: 1.1 })] },
      { elements: [bumper(), bumper()] },
      { omit: ['bumpers'], elements: [bumper()] },
      { omit: ['pins'], elements: [bumper()] },
      { omit: ['bumpers', 'pins'], elements: [] },
      { omit: ['nanoLoom'], elements: [] },
      { elements: [wall([0, 5], [3, 5])] },
      { elements: [wall([0, 5], [3, 5.25])] },
      { elements: [wall([-1, 8], [1, 8])] },
      { elements: [target()] },
      { elements: [target({ to: { x: 1, z: 8.001 } })] },
      { elements: [target({ from: { x: -1.5, z: 8 } })] },
      // What a program's handlers name is part of the table too: which targets complete together, and as what.
      { elements: [target({ id: 'a' })] },
      { elements: [target({ bank: 'a' })] },
      { elements: [target({ bank: 'b' })] },
      { elements: [target({ bank: 'a' }), target({ bank: 'a', from: { x: 2, z: 8 }, to: { x: 4, z: 8 } })] },
      { elements: [target({ bank: 'a' }), target({ bank: 'b', from: { x: 2, z: 8 }, to: { x: 4, z: 8 } })] },
      { elements: [magnet()] },
      { elements: [magnet({ id: 'n' })] },
      { elements: [magnet({ x: 0.001 })] },
      { elements: [magnet({ radius: 2 })] },
      { elements: [magnet({ pull: 41 })] },
      { elements: [magnet({ holdTicks: 46 })] },
    ]
    const hashes = [VANILLA_RULES_HASH, ...tables.map(hashOf)]
    expect(new Set(hashes).size).toBe(tables.length + 1)
  })

  it('the slice 1 hashes stand: a table without targets hashes as it did', () => {
    expect(hashOf()).toBe('a46a08bbeb7d6b2db2e5bf5c43f16347343b10a89e82a50e60c8958b3edb8528')
    expect(rulesHash(runRulesOf(lab))).toBe('8d458155345047dead18a312c4a0bebc07438e9f803d50c66cf503b376c3954f')
  })

  it('two banks that differ only in colour share a board', () => {
    const bank = (...colors: Array<string | undefined>): Playfield => ({
      elements: colors.map((color, i) => target({ bank: 'fire', id: `t${i}`, from: { x: i * 2, z: 8 }, to: { x: i * 2 + 1.5, z: 8 }, ...(color ? { color } : {}) })),
    })
    expect(hashOf(bank('#ff0000', '#00ff00'))).toBe(hashOf(bank('#0000ff', undefined)))
    expect(runPlayfieldOf(bank('#ff0000'))).toEqual({ elements: [{ kind: 'target', from: { x: 0, z: 8 }, to: { x: 1.5, z: 8 }, id: 't0', bank: 'fire' }] })
    expect(Object.keys(runPlayfieldOf({ elements: [target()] })!.elements[0]!)).toEqual(['kind', 'from', 'to'])
  })

  it('colour, a spelled-out default and the order of `omit` do not split a board', () => {
    expect(hashOf({ elements: [bumper({ color: '#ff0000' })] })).toBe(hashOf({ elements: [bumper()] }))
    expect(hashOf({ elements: [bumper({ scale: 1 })] })).toBe(hashOf({ elements: [bumper()] }))
    expect(hashOf({ elements: [magnet({ ...DEFAULT_MAGNET, color: '#00ff00' })] })).toBe(hashOf({ elements: [magnet()] }))
    expect(hashOf({ omit: ['pins', 'bumpers', 'pins'].slice(0, 2) as Playfield['omit'], elements: [] })).toBe(hashOf({ omit: ['bumpers', 'pins'], elements: [] }))
  })

  it('a tape carries its table: the run rules survive JSON and a tampered table is refused', async () => {
    const live = await resolveRunRules({ replay: null, machine: lab })
    expect(live.ok).toBe(true)
    if (!live.ok) return
    expect(live.rules.playfield).toEqual(runPlayfieldOf(labPlayfield))
    expect(JSON.stringify(live.rules)).not.toContain('color')
    const rules = JSON.parse(JSON.stringify(live.rules)) as Record<string, unknown>
    expect(parseWith(RunRulesSchema, rules).ok).toBe(true)
    expect(await resolveRunRules({ replay: { rulesHash: live.hash, rules }, machine: null })).toEqual(live)

    const moved = structuredClone(rules) as { playfield: { elements: Array<{ x: number }> } }
    moved.playfield.elements[0]!.x += 0.5
    expect(await resolveRunRules({ replay: { rulesHash: live.hash, rules: moved }, machine: null })).toMatchObject({ ok: false })
    expect(await resolveRunRules({ replay: { rulesHash: VANILLA_RULES_HASH, rules }, machine: null })).toMatchObject({ ok: false })
  })
})

describe('wall poses', () => {
  it('turn the box onto the segment, whichever end comes first', () => {
    for (const [from, to] of [[[0, 0], [3, 0]], [[0, 0], [0, 4]], [[-2, 1], [4, 6]], [[-2, 6], [4, 1]], [[5, 2], [-7, 3]]] as const) {
      const a = { x: from[0], z: from[1] }
      const b = { x: to[0], z: to[1] }
      for (const pose of [wallPose(a, b), wallPose(b, a)]) {
        const { x, y, z, w } = pose.rotation
        expect(x * x + y * y + z * z + w * w).toBeCloseTo(1, 14)
        expect(pose.length).toBeCloseTo(Math.hypot(b.x - a.x, b.z - a.z), 12)
        // Local +x through the quaternion, half a length each way, is the two ends.
        const dx = (1 - 2 * y * y) * (pose.length / 2)
        const dz = -2 * w * y * (pose.length / 2)
        const ends = [{ x: pose.center.x - dx, z: pose.center.z - dz }, { x: pose.center.x + dx, z: pose.center.z + dz }]
        // Which end is which is the caller's order; a pose has none.
        const want = Math.abs(ends[0]!.x - a.x) + Math.abs(ends[0]!.z - a.z) < 1e-6 ? [a, b] : [b, a]
        ends.forEach((e, i) => {
          expect(e.x).toBeCloseTo(want[i]!.x, 12)
          expect(e.z).toBeCloseTo(want[i]!.z, 12)
        })
      }
    }
  })

  it('agree with the yaw quaternion the other builders use', () => {
    const pose = wallPose({ x: 0, z: 0 }, { x: 2, z: 2 })
    const yaw = quatFromEulerAngles(0, -Math.PI / 4, 0)
    expect(pose.rotation.y).toBeCloseTo(yaw.y, 14)
    expect(pose.rotation.w).toBeCloseTo(yaw.w, 14)
  })

  it('never use a library function whose last bit a browser may choose', () => {
    const code = readFileSync(join(root, 'src/table/playfield.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, '')
    expect(code.match(/Math\.(sin|cos|tan|atan2?|asin|acos|hypot|pow|exp|log)\b/g)).toBeNull()
  })
})

describe('the table a playfield builds', () => {
  const build = (playfield: Parameters<HeadlessTable['rebuildMutableToys']>[1]) => {
    const world = new WasmTableWorld(asSimEngine(makeFakeWasmEngine()), { x: 0, y: -9.81, z: -5 })
    const table = new HeadlessTable(world, api)
    table.createBumpers()
    table.createSlingshots()
    table.createPachinkoField(null)
    table.rebuildMutableToys(null, playfield)
    const exported = new Set<PhysicsBody>(table.getWasmExportBodies())
    const bodies = world.allBodies().filter((b: WasmBody) => exported.has(b))
    return {
      table,
      shapes: bodies.map((b) => b.colliders.map((c) => c.desc.shape.kind).join('+')),
      authored: bodies.map((b) => ({ at: b.translation(), turned: b.rotation(), colliders: b.colliders.map((c) => c.desc) })),
    }
  }

  it('is the same from a machine file and from the tape it recorded', () => {
    expect(build(labPlayfield).authored).toEqual(build(runPlayfieldOf(labPlayfield)!).authored)
  })

  it('replaces the omitted bumpers and ends with the walls, all in the C++ export', () => {
    expect(build(labPlayfield).shapes).toEqual([
      'box', 'box', // slingshots
      ...Array<string>(4).fill('sphere+cylinder'),
      'pinField',
      'box', 'box', 'box',
    ])
  })

  it('adds to the vanilla bumpers unless told otherwise', () => {
    expect(playfieldBumpers({ elements: [bumper()] })).toEqual([...VANILLA_BUMPERS, { x: 1, z: 5, scale: 1, color: '#ffaa00' }])
  })

  it('can do without pins; the catcher stays a target', () => {
    const { shapes, table } = build({ omit: ['bumpers', 'pins'], elements: [] })
    expect(shapes).toEqual(['box', 'box'])
    expect(table.getTargetBodies()).toHaveLength(1)
  })

  it('a rebuild for a vanilla run leaves nothing of it behind', () => {
    const { table } = build(labPlayfield)
    const vanilla = build(null)
    table.rebuildMutableToys(null)
    expect(table.getBumperBodies()).toHaveLength(vanilla.table.getBumperBodies().length)
    expect(table.getWasmExportBodies()).toHaveLength(vanilla.table.getWasmExportBodies().length)
  })

  it('clears the pins a ball would wedge against, and no more than the wall\'s surroundings', () => {
    const { keepOuts } = playfieldPins({ elements: [wall([-6, 2], [6, 14])] })
    const cleared = (x: number, z: number) => keepOuts.some((k) => x >= k.minX && x <= k.maxX && z >= k.minZ && z <= k.maxZ)
    for (let t = 0; t <= 1; t += 0.05) expect(cleared(-6 + 12 * t, 2 + 12 * t)).toBe(true)
    expect(cleared(-5, 13)).toBe(false)
    expect(cleared(5, 3)).toBe(false)
  })
})

describe('starting a run on a playfield', () => {
  const recordTable = () => {
    const calls: string[] = []
    const table: MachineStartTable = {
      rebuildMutableToys: (layout, playfield) => calls.push(`rebuild:${layout ? 'layout' : 'null'}:${playfield ? 'playfield' : 'none'}`),
      applyFeederGameplayFlags: (flags) => calls.push(`feeders:${flags === null ? 'all' : 'some'}`),
      rebuildHandleCaches: () => calls.push('caches'),
    }
    return { calls, table }
  }

  it('plays the machine\'s table whatever the menu or a link selected, and names no seeded one', () => {
    const state = getDailyCascadeState()
    for (const select of [() => state.setMode('daily'), () => state.setMode('weekly'), () => state.setFreeSeed(7)]) {
      select()
      expect(resolveRunStart({ replay: null, challengeSeed: 42, campaign: false, playfield: true })).toEqual({ kind: 'vanilla' })
      expect(state.describeForReplay()).toBeNull()
      expect(state.getLeaderboardMapId('neon-helix')).toBe('neon-helix')
    }
  })

  it('arms the feeders it did not omit', () => {
    expect(playfieldFeeders({ elements: [bumper()] })).toBeNull()
    expect(playfieldFeeders(labPlayfield)).toEqual({ magSpin: true, nanoLoom: false, prismCore: false, gaussCannon: true, quantumTunnel: true })
  })

  it('is rebuilt on every start, and a vanilla run after it puts today\'s table back once', () => {
    const { calls, table } = recordTable()
    applyMachineOnStart({ kind: 'vanilla' }, table, labPlayfield)
    applyMachineOnStart({ kind: 'vanilla' }, table, labPlayfield)
    expect(calls).toEqual(['rebuild:null:playfield', 'feeders:some', 'caches', 'rebuild:null:playfield', 'feeders:some', 'caches'])
    calls.length = 0
    applyMachineOnStart({ kind: 'vanilla' }, table)
    applyMachineOnStart({ kind: 'vanilla' }, table)
    expect(calls).toEqual(['rebuild:null:none', 'feeders:all', 'caches'])
  })
})
