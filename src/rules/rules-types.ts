/**
 * The rules a run plays under (#556): the scoring part of `MachineDescriptor.rules` with its program
 * resolved — `balls`, `fever` and `program`, never `cascade` (a seeded table has its own board name
 * and is rebuilt from the tape's seed) — plus the machine's `playfield` when it has one (#658), its
 * physics fields only. A board is keyed by (map, `rulesHash`), so geometry has to be in here: the
 * same rules on a different table are a different game. This is the object `rulesHash` hashes and a
 * tape carries inline.
 *
 * Types only.
 */

import type { MachineRules } from '../schemas/rules'
import type { RulesProgram } from '../schemas/rules-program'
import type { RunPlayfield } from '../schemas/playfield'

export type RunRules = Pick<MachineRules, 'balls' | 'fever'> & { program: RulesProgram; playfield?: RunPlayfield }
