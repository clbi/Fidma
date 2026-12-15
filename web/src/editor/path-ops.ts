/**
 * Path operations on nodes (E-06): flatten a shape into an editable vector,
 * boolean operations on several shapes, and writing an edited network back
 * with the node's box fitted to it.
 */
import {
  applyToPoint,
  booleanOperation,
  flattenShape,
  invert,
  localMatrix,
  multiply,
  nodeShape,
  polygonsToVectorNetwork,
  transformShape,
  type BooleanOperation,
  type Scene,
} from '../canvas'
import type { FileDoc, NodePatch } from '../doc/file.ts'
import type { NodeId, SceneNode, VectorNetwork } from '../doc/schema.ts'
import { topLevel } from './transform.ts'
import { normalizeNetwork, shapeToNetwork } from './vector.ts'

/** Fields a converted node keeps from the original. */
function carried(node: SceneNode) {
  const keep: Record<string, unknown> = {
    name: node.name,
    visible: node.visible,
    opacity: node.opacity,
    blendMode: node.blendMode,
    effects: node.effects,
    exportSettings: node.exportSettings,
  }
  if ('fills' in node) {
    keep.fills = node.fills
    keep.strokes = node.strokes
    keep.strokeWeight = node.strokeWeight
    keep.strokeAlign = node.strokeAlign
    keep.strokeCap = node.strokeCap
    keep.strokeJoin = node.strokeJoin
    keep.strokeDashes = node.strokeDashes
  }
  return keep
}

function positionOf(file: FileDoc, id: NodeId): number {
  const parent = file.parentOf(id)
  return parent ? file.children(parent).findIndex((n) => n.id === id) : 0
}

/**
 * Writes a network to a vector node and fits the node's box to it, moving
 * the node so the drawing stays where it is.
 */
export function writeNetwork(file: FileDoc, id: NodeId, net: VectorNetwork): void {
  const node = file.node(id)
  if (node?.type !== 'vector') return
  const fit = normalizeNetwork(net)
  // With a flip the box mirrors around its own size; keep the box then.
  if (node.flipX || node.flipY) {
    file.update<'vector'>(id, { vectorNetwork: net })
    return
  }
  const m = localMatrix(node)
  const origin = applyToPoint(m, fit.offset)
  file.update<'vector'>(id, {
    vectorNetwork: fit.net,
    x: origin.x,
    y: origin.y,
    width: fit.width,
    height: fit.height,
  })
}

/** Turns each node into a vector node with the same outline. Returns the new ids. */
export function flattenNodes(file: FileDoc, scene: Scene, ids: Iterable<NodeId>): NodeId[] {
  const out: NodeId[] = []
  file.transact(() => {
    for (const id of topLevel(scene, ids)) {
      const node = file.node(id)
      if (!node || node.type === 'page' || node.type === 'vector') {
        if (node?.type === 'vector') out.push(id)
        continue
      }
      const shape = nodeShape(node)
      const parent = file.parentOf(id)
      if (!shape || !parent || file.children(id).length > 0) continue
      const position = positionOf(file, id)
      file.remove(id)
      const vector = file.addNode('vector', { parentId: parent, position }, {
        ...carried(node),
        x: node.x,
        y: node.y,
        width: node.width,
        height: node.height,
        rotation: node.rotation,
        flipX: node.flipX,
        flipY: node.flipY,
        vectorNetwork: shapeToNetwork(shape),
      } as NodePatch<'vector'>)
      out.push(vector.id)
    }
  })
  return out
}

/**
 * Combines shapes into one vector node with a boolean operation, in paint
 * order (the bottom shape is the one others are subtracted from). The result
 * takes the bottom shape's place and style. Returns its id, or null when
 * fewer than one shape has an outline.
 */
export function booleanNodes(file: FileDoc, scene: Scene, ids: Iterable<NodeId>, op: BooleanOperation): NodeId | null {
  const list = topLevel(scene, ids)
    .filter((id) => {
      const n = scene.get(id)
      return n && n.type !== 'page' && n.type !== 'group' && n.type !== 'text' && scene.childrenOf(id).length === 0
    })
    .sort((a, b) => scene.paintOrder(a) - scene.paintOrder(b))
  if (list.length < 2) return null
  const bottom = scene.get(list[0]) as SceneNode
  const parent = scene.parentOf(list[0])
  if (!parent) return null
  const toParent = invert(scene.worldMatrix(parent))
  if (!toParent) return null
  const inputs = list.map((id) => {
    const shape = nodeShape(scene.get(id) as SceneNode)!
    const inParent = transformShape(shape, multiply(toParent, scene.worldMatrix(id)))
    return { polygons: flattenShape(inParent, 0.1), fillRule: shape.fillRule }
  })
  const polygons = booleanOperation(op, inputs)
  const fit = normalizeNetwork(polygonsToVectorNetwork(polygons))
  let result: NodeId | null = null
  file.transact(() => {
    const position = positionOf(file, list[0])
    for (const id of list) file.remove(id)
    const vector = file.addNode('vector', { parentId: parent, position }, {
      ...carried(bottom),
      name: OP_NAMES[op],
      x: fit.offset.x,
      y: fit.offset.y,
      width: fit.width,
      height: fit.height,
      vectorNetwork: fit.net,
    } as NodePatch<'vector'>)
    result = vector.id
  })
  return result
}

const OP_NAMES: Record<BooleanOperation, string> = {
  union: 'Union',
  subtract: 'Subtract',
  intersect: 'Intersect',
  exclude: 'Exclude',
}
