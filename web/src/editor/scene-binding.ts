/**
 * Keeps a canvas Scene in step with a FileDoc: the scene starts with every
 * node of the file and then applies each change event, so the renderer and
 * the spatial index see edits from this client, other peers and storage.
 */
import { Scene } from '../canvas'
import type { FidmaNode } from '../doc/schema.ts'
import type { FileDoc } from '../doc/file.ts'

export function bindScene(file: FileDoc, scene = new Scene()): { scene: Scene; dispose: () => void } {
  const pageIds = () => file.pages().map((p) => p.id)
  scene.reset(file.nodes(), pageIds())
  const dispose = file.onChange((change) => {
    const set: FidmaNode[] = []
    const remove = [...change.removed]
    for (const id of change.changed) {
      const node = file.node(id)
      if (node) set.push(node)
      else remove.push(id)
    }
    scene.apply({ set, remove, pages: change.pages || change.structure ? pageIds() : undefined })
  })
  return { scene, dispose }
}
