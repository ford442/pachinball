/**
 * Rules lamps on the drawn deck, never the flat physics plane. Cues only dirty the board:
 * the current engine is authoritative, including after a run change or a late import.
 */
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder'
import '@babylonjs/core/Meshes/thinInstanceMesh'
import type { Mesh } from '@babylonjs/core/Meshes/mesh'
import type { TransformNode } from '@babylonjs/core/Meshes/transformNode'
import type { MachineDescriptor } from '../../schemas/machine'
import type { PhysicsHost } from './types'
import type { ScoringBridge } from './scoring-bridge'
import type { RulesEngine } from '../../rules/rules-engine'
import { GameConfig } from '../../config'
import { PALETTE, INTENSITY } from '../../game-elements/visual-palette'
import { parseHexColorUnit } from '../../core/color'
import { getTransientUnlitMaterial } from '../../materials/material-transient'

type LampHost = Pick<PhysicsHost, 'accessibility' | 'adventureMode'> & {
  readonly playfieldGroup?: TransformNode | null
  readonly machine?: Pick<MachineDescriptor, 'lamps'> | null
}
type LampSource = Pick<ScoringBridge, 'getRulesEngine' | 'getRunRules'>

interface Lamp {
  id: string
  r: number
  g: number
  b: number
}

export class LampBoard {
  private mesh: Mesh | null = null
  private engine: RulesEngine | null = null
  private readonly warned = new Set<string>()
  private lamps: Lamp[] = []
  private colors = new Float32Array(0)

  constructor(private readonly host: LampHost, private readonly source: LampSource) {}

  update(dirty: boolean): void {
    const engine = this.source.getRulesEngine()
    if (engine !== this.engine) {
      this.engine = engine
      this.build()
      dirty = true
    }
    const mesh = this.mesh
    if (!mesh) return
    const visible = !this.host.adventureMode?.isActive()
    if (mesh.isEnabled(false) !== visible) mesh.setEnabled(visible)
    if (!dirty) return
    for (let i = 0; i < this.lamps.length; i++) {
      const lamp = this.lamps[i]!
      const intensity = engine.isLit(lamp.id) ? INTENSITY.ACTIVE : INTENSITY.AMBIENT
      const o = i * 4
      this.colors[o] = lamp.r * intensity
      this.colors[o + 1] = lamp.g * intensity
      this.colors[o + 2] = lamp.b * intensity
      this.colors[o + 3] = 1
    }
    mesh.thinInstanceBufferUpdated('color')
  }

  private build(): void {
    this.dispose()
    const parent = this.host.playfieldGroup
    if (!parent) return
    const names = new Set<string>()
    for (const handler of this.source.getRunRules().program.handlers) {
      for (const action of handler.do) if ('light' in action) names.add(action.light)
    }
    const placements: Array<{ x: number; z: number; radius: number }> = []
    for (const id of names) {
      const authored = this.host.machine?.lamps?.[id]
      const sensor = GameConfig.table.laneSensors.find((lane) => lane.id === id)
      const position = authored ?? sensor?.position
      if (!position) {
        if (!this.warned.has(id)) {
          this.warned.add(id)
          console.warn(`[lamps] No playfield placement for "${id}"`)
        }
        continue
      }
      const rgb = parseHexColorUnit(authored?.color ?? PALETTE.CYAN)
      this.lamps.push({ id, ...rgb })
      placements.push({ x: position.x, z: position.z, radius: authored?.radius ?? 0.45 })
    }
    if (!this.lamps.length) return
    const matrices = new Float32Array(this.lamps.length * 16)
    this.colors = new Float32Array(this.lamps.length * 4)
    for (let i = 0; i < placements.length; i++) {
      const p = placements[i]!
      const o = i * 16
      // Babylon's disc faces -Z; +90° about X faces it up on the local XZ deck.
      matrices[o] = p.radius
      matrices[o + 6] = p.radius
      matrices[o + 9] = -p.radius
      matrices[o + 12] = p.x
      matrices[o + 13] = -0.93
      matrices[o + 14] = p.z
      matrices[o + 15] = 1
    }
    const scene = parent.getScene()
    const mesh = MeshBuilder.CreateDisc('rules-lamps', { radius: 1, tessellation: 32 }, scene)
    mesh.parent = parent
    mesh.material = getTransientUnlitMaterial(scene)
    mesh.isPickable = false
    mesh.doNotSyncBoundingInfo = true
    mesh.alwaysSelectAsActiveMesh = true
    mesh.thinInstanceSetBuffer('matrix', matrices, 16, false)
    mesh.thinInstanceSetBuffer('color', this.colors, 4, false)
    mesh.thinInstanceCount = this.lamps.length
    this.mesh = mesh
  }

  dispose(): void {
    this.mesh?.dispose()
    this.mesh = null
    this.lamps = []
  }
}
