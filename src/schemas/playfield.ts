/**
 * A machine's playfield (`MachineDescriptor.playfield`, #658): what stands on its table, as
 * plain JSON. Absent → today's table, which is why old share links and tapes are unchanged.
 *
 * Two schemas of one shape. `PlayfieldSchema` is what a machine file writes: defaults may be left
 * out, and presentation (`color`) sits next to the geometry. `RunPlayfieldSchema` is what a run is
 * played on: the physics fields only, every default filled. The second one is part of the run rules
 * (`RunRules.playfield`), so `rulesHash` covers the geometry, a tape carries its table inline, and
 * two machines with the same rules but different tables never share a leaderboard.
 * `src/table/playfield.ts` turns the first into the second and authors the colliders.
 *
 * A wall or a target is its two endpoints, not a centre and an angle: its rotation then needs only `sqrt`, which
 * is exact everywhere, where `sin` / `cos` may differ in the last bit between browsers and Node.
 *
 * Pure TS — no Babylon, no DOM.
 */

import * as v from 'valibot'
import { CATCHER_TARGET_ID } from '../table/target-bank'
import { inRange, isRecord, safePath, strict, withCrossCheck } from './schema-kit'

/** Limits the schema enforces; docs/MACHINES.md repeats them. */
export const PLAYFIELD_LIMITS = {
  elements: 32,
  /** Bumper centres: clear of the side walls, the flippers' sweep and the launch lane (x ≥ 8.5). */
  bumper: { x: { min: -9, max: 8 }, z: { min: -1, max: 19 }, scale: { min: 0.6, max: 1.6 } },
  /** Wall endpoints. A wall may touch the left wall, never the launch lane. */
  wall: { x: { min: -9.9, max: 8.4 }, z: { min: -1.5, max: 19.9 }, minLength: 0.5 },
  /** Target faces: a wall's range, but a target is one short plate — a row of them is several elements. */
  target: { x: { min: -9.9, max: 8.4 }, z: { min: -1.5, max: 19.9 }, minLength: 0.5, maxLength: 3 },
} as const

/** Target ids and bank names: what a rules program's `id` / `kind` and `resetBank` say. */
const TARGET_NAME = /^[a-z][a-zA-Z0-9_-]{0,31}$/

/**
 * Today's toys a playfield can leave out: the bumpers, the pins, and each feeder (`FeederKey`), which
 * then stands idle and hidden. The catcher, slingshots, lanes and obstacles always stay.
 */
const PLAYFIELD_OMITTABLE = [
  'bumpers', 'pins', 'magSpin', 'nanoLoom', 'prismCore', 'gaussCannon', 'quantumTunnel',
] as const

const { bumper: B, wall: W, target: T } = PLAYFIELD_LIMITS
const color = () => v.optional(safePath(/^#[0-9a-f]{6}$/, 'must be a lower-case #rrggbb colour'))
const wallEnd = () => strict({ x: inRange(W.x), z: inRange(W.z) }, 'must be { x, z }')
const targetEnd = () => strict({ x: inRange(T.x), z: inRange(T.z) }, 'must be { x, z }')
const targetName = () =>
  v.optional(v.pipe(v.string('must be a name'), v.regex(TARGET_NAME, 'a name: a lower-case letter, then letters, digits, _ or - (≤ 32)')))

const bumperFields = { kind: v.literal('bumper'), x: inRange(B.x), z: inRange(B.z) }
const wallFields = { kind: v.literal('wall'), from: wallEnd(), to: wallEnd() }
/**
 * A drop target: a plate between two ends that goes down when a ball hits it. `id` names it in the
 * rules' `target` event, `bank` the group it completes with; without a bank it comes back by itself.
 */
const targetFields = { kind: v.literal('target'), from: targetEnd(), to: targetEnd(), id: targetName(), bank: targetName() }
const KIND_MESSAGE = 'must be an element with a `kind`: bumper | wall | target'

const elementList = <S extends v.GenericSchema>(element: S) =>
  withCrossCheck(
    v.pipe(v.array(element, 'must be an array'), v.maxLength(PLAYFIELD_LIMITS.elements, `at most ${PLAYFIELD_LIMITS.elements} elements`)),
    (elements, issue, clean) => {
      if (!clean || !Array.isArray(elements)) return
      const ids = new Set<unknown>([CATCHER_TARGET_ID])
      elements.forEach((el: unknown, i) => {
        if (!isRecord(el) || !isRecord(el.from) || !isRecord(el.to)) return
        const dx = Number(el.to.x) - Number(el.from.x)
        const dz = Number(el.to.z) - Number(el.from.z)
        const squared = dx * dx + dz * dz
        if (el.kind === 'wall' && squared < W.minLength * W.minLength) issue([i, 'to'], `a wall is at least ${W.minLength} long`)
        if (el.kind !== 'target') return
        if (squared < T.minLength * T.minLength || squared > T.maxLength * T.maxLength) {
          issue([i, 'to'], `a target is ${T.minLength} to ${T.maxLength} long`)
        }
        if (el.id === undefined) return
        if (ids.has(el.id)) issue([i, 'id'], el.id === CATCHER_TARGET_ID ? `${CATCHER_TARGET_ID} is the pachinko catcher` : `duplicate target id ${JSON.stringify(el.id)}`)
        ids.add(el.id)
      })
    },
  )

const omitList = () =>
  v.optional(
    v.pipe(
      v.array(v.picklist(PLAYFIELD_OMITTABLE, `must be one of ${PLAYFIELD_OMITTABLE.join(' | ')}`), 'must be an array'),
      v.maxLength(PLAYFIELD_OMITTABLE.length, `at most ${PLAYFIELD_OMITTABLE.length} entries`),
    ),
  )

/** As a machine file writes it. */
export const PlayfieldSchema = strict({
  /** Vanilla toys this table does without; the elements are added to the rest. */
  omit: omitList(),
  elements: elementList(
    v.variant(
      'kind',
      [
        strict({ ...bumperFields, scale: v.optional(inRange(B.scale)), color: color() }),
        strict({ ...wallFields, color: color() }),
        strict({ ...targetFields, color: color() }),
      ],
      KIND_MESSAGE,
    ),
  ),
})
export type Playfield = v.InferOutput<typeof PlayfieldSchema>
export type PlayfieldElement = Playfield['elements'][number]

/** As a run plays it and a tape carries it: no presentation, no defaults left out. */
export const RunPlayfieldSchema = strict({
  omit: omitList(),
  elements: elementList(v.variant('kind', [strict({ ...bumperFields, scale: inRange(B.scale) }), strict(wallFields), strict(targetFields)], KIND_MESSAGE)),
})
export type RunPlayfield = v.InferOutput<typeof RunPlayfieldSchema>
