/**
 * Editing helpers for the prototype tab (O-03): screens of a page, default
 * reactions, starting frames (flows) and the connections drawn on the canvas.
 */
import type { FileDoc, NodePatch } from '../../doc/file.ts'
import { DEFAULT_TRANSITION, newNodeId, type NodeId, type PageNode, type PrototypeAction, type PrototypeFlow, type Reaction, type SceneNode } from '../../doc/schema.ts'

const SCREEN_TYPES = new Set(['frame', 'component', 'component-set', 'instance'])

export interface Screen {
  id: NodeId
  name: string
}

/** Top-level frames of a page, as the layers panel lists them (top first). */
export function screensOf(file: FileDoc, pageId: NodeId): Screen[] {
  return file
    .children(pageId)
    .filter((n) => SCREEN_TYPES.has(n.type))
    .reverse()
    .map((n) => ({ id: n.id, name: n.name || 'Frame' }))
}

/** The top-level frame a node is in. */
export function screenOf(file: FileDoc, pageId: NodeId, id: NodeId): NodeId | null {
  let cur: NodeId | null = id
  while (cur !== null) {
    const parent = file.parentOf(cur)
    if (parent === pageId) return cur
    cur = parent
  }
  return null
}

/** A new click interaction that goes to the first other screen. */
export function newReaction(file: FileDoc, pageId: NodeId, nodeId: NodeId): Reaction {
  const own = screenOf(file, pageId, nodeId)
  const target = screensOf(file, pageId).find((s) => s.id !== own)
  if (!target) return { trigger: 'click', action: { type: 'back' } }
  return { trigger: 'click', action: { type: 'navigate', destinationId: target.id, transition: { ...DEFAULT_TRANSITION } } }
}

/** Changes the kind of an action, keeping its destination and transition where they fit. */
export function changeActionType(action: PrototypeAction, type: PrototypeAction['type'], fallback: NodeId | null): PrototypeAction {
  const destinationId = 'destinationId' in action ? action.destinationId : fallback
  const transition = 'transition' in action ? action.transition : { ...DEFAULT_TRANSITION }
  switch (type) {
    case 'navigate':
      return destinationId ? { type, destinationId, transition } : action
    case 'overlay':
      return destinationId ? { type, destinationId, position: 'center', closeOnOutsideClick: true, background: true, transition: { ...transition, type: 'dissolve' } } : action
    case 'close-overlay':
    case 'back':
      return { type }
  }
}

export function setReactions(file: FileDoc, id: NodeId, reactions: Reaction[]): void {
  file.update(id, { reactions } as NodePatch<'rectangle'>)
}

export function flowsOf(file: FileDoc, pageId: NodeId): PrototypeFlow[] {
  const page = file.node(pageId) as PageNode | null
  return page?.flows ?? []
}

export function setFlows(file: FileDoc, pageId: NodeId, flows: PrototypeFlow[]): void {
  file.update(pageId, { flows } as NodePatch<'page'>)
}

/** Makes a screen a starting frame (a new flow named after it), or stops it being one. */
export function setStartingFrame(file: FileDoc, pageId: NodeId, frameId: NodeId, on: boolean): void {
  const flows = flowsOf(file, pageId)
  if (on) {
    if (flows.some((f) => f.startNodeId === frameId)) return
    const n = flows.length + 1
    setFlows(file, pageId, [...flows, { id: newNodeId(), name: `Flow ${n}`, startNodeId: frameId }])
  } else {
    setFlows(file, pageId, flows.filter((f) => f.startNodeId !== frameId))
  }
}

export interface Connection {
  from: NodeId
  to: NodeId
  trigger: Reaction['trigger']
  overlay: boolean
}

/** Links between nodes and the screens they lead to, for the canvas. */
export function connections(nodes: Iterable<SceneNode>, isScreen: (id: NodeId) => boolean): Connection[] {
  const out: Connection[] = []
  for (const node of nodes) {
    for (const r of node.reactions) {
      if ((r.action.type === 'navigate' || r.action.type === 'overlay') && isScreen(r.action.destinationId)) {
        out.push({ from: node.id, to: r.action.destinationId, trigger: r.trigger, overlay: r.action.type === 'overlay' })
      }
    }
  }
  return out
}
