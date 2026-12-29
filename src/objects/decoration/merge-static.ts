import type { Material } from '@babylonjs/core/Materials/material'
import { Mesh } from '@babylonjs/core/Meshes/mesh'
import type { TransformNode } from '@babylonjs/core/Meshes/transformNode'

/**
 * Merge the meshes into one, in world space, and dispose them. For decoration that never moves and
 * that nothing looks up by name; the result carries the sources' material.
 */
export function mergeStatic(name: string, meshes: Mesh[]): Mesh | null {
  if (meshes.length < 2) return meshes[0] ?? null
  const merged = Mesh.MergeMeshes(meshes, true, true, undefined, false, false)
  if (merged) merged.name = name
  return merged
}

/**
 * Replace the static meshes parented to `root` by one mesh per material: a draw call each, instead of
 * one per piece (#657). The merged meshes hang off `root`, so moving or disabling it still works.
 */
export function mergeByMaterial(root: TransformNode): void {
  const byMaterial = new Map<Material, Mesh[]>()
  for (const mesh of root.getChildMeshes(true)) {
    // Merging disposes its sources, and a disposed mesh takes its children along: leave parents alone.
    if (!(mesh instanceof Mesh) || !mesh.material || mesh.getChildren().length > 0) continue
    const group = byMaterial.get(mesh.material)
    if (group) group.push(mesh)
    else byMaterial.set(mesh.material, [mesh])
  }
  for (const [material, meshes] of byMaterial) mergeStatic(`${material.name}Merged`, meshes)?.setParent(root)
}
