/**
 * The logic behind the properties panel (E-09): reading a value shared by
 * the selected layers, and the patches that set placement, align and
 * distribute. Pure: reads the scene, returns patches.
 */
import { boundsOfBox, type Rect, type Scene } from '../canvas'
import type { Color, Effect, FidmaNode, NodeId, Paint, SceneNode, ShadowEffect, SolidPaint } from '../doc/schema.ts'
import { moveNodes, normalizeAngle, rotateNodes, topLevel, type Patches, type PlacementPatch } from './transform.ts'

/** Marks a value that differs between the selected layers. */
export const MIXED = Symbol('mixed')
export type Mixed<T> = T | typeof MIXED

function same(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b)
}

/**
 * The value of `read` shared by all nodes, MIXED when they differ, or
 * undefined when no node has it (read returns undefined).
 */
export function common<T>(nodes: readonly FidmaNode[], read: (node: FidmaNode) => T | undefined): Mixed<T> | undefined {
  let found = false
  let value: T | undefined
  for (const node of nodes) {
    const v = read(node)
    if (v === undefined) continue
    if (!found) {
      found = true
      value = v
    } else if (!same(value, v)) {
      return MIXED
    }
  }
  return found ? value : undefined
}

/** Reads a field of a node, or undefined when its type has no such field. */
export function field<K extends string>(key: K): (node: FidmaNode) => unknown {
  return (node) => (key in node ? (node as unknown as Record<K, unknown>)[key] : undefined)
}

/** Whether every node has the field. */
export function allHave(nodes: readonly FidmaNode[], key: string): boolean {
  return nodes.length > 0 && nodes.every((n) => key in n)
}

// ---------------------------------------------------------------------------
// Colours
// ---------------------------------------------------------------------------

const hex2 = (v: number) =>
  Math.round(Math.min(1, Math.max(0, v)) * 255)
    .toString(16)
    .padStart(2, '0')
    .toUpperCase()

/** RRGGBB, without alpha. */
export function colorToHex(c: Color): string {
  return hex2(c.r) + hex2(c.g) + hex2(c.b)
}

/** Parses RGB, RRGGBB or RRGGBBAA, with or without '#'. Alpha defaults to `alpha`. */
export function parseHex(text: string, alpha = 1): Color | null {
  let s = text.trim().replace(/^#/, '')
  if (!/^[0-9a-f]+$/i.test(s)) return null
  if (s.length === 3) s = s.replace(/./g, (ch) => ch + ch)
  if (s.length !== 6 && s.length !== 8) return null
  const n = (i: number) => parseInt(s.slice(i, i + 2), 16) / 255
  return { r: n(0), g: n(2), b: n(4), a: s.length === 8 ? n(6) : alpha }
}

/** CSS colour for a swatch. */
export function cssColor(c: Color, opacity = 1): string {
  const ch = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255)
  return `rgba(${ch(c.r)}, ${ch(c.g)}, ${ch(c.b)}, ${Math.round(c.a * opacity * 1000) / 1000})`
}

// ---------------------------------------------------------------------------
// Defaults for new paints and effects
// ---------------------------------------------------------------------------

export const NEW_FILL_COLOR: Color = { r: 0xd9 / 255, g: 0xd9 / 255, b: 0xd9 / 255, a: 1 }
export const NEW_STROKE_COLOR: Color = { r: 0, g: 0, b: 0, a: 1 }

export function solidPaint(color: Color): SolidPaint {
  return { type: 'solid', color, opacity: 1, visible: true }
}

/** Default effect of each type. */
export function newEffect(type: Effect['type']): Effect {
  if (type === 'layer-blur' || type === 'background-blur') return { type, radius: 4, visible: true }
  return {
    type,
    color: { r: 0, g: 0, b: 0, a: 0.25 },
    offset: { x: 0, y: 4 },
    radius: 4,
    spread: 0,
    visible: true,
  }
}

const isShadow = (e: Effect): e is ShadowEffect => e.type === 'drop-shadow' || e.type === 'inner-shadow'

/** Changes an effect's type, keeping the fields both types have. */
export function changeEffectType(effect: Effect, type: Effect['type']): Effect {
  const next = newEffect(type)
  next.radius = effect.radius
  next.visible = effect.visible
  if (isShadow(effect) && isShadow(next)) {
    next.color = effect.color
    next.offset = effect.offset
    next.spread = effect.spread
  }
  return next
}

/** Short label of a paint for the panel. */
export function paintLabel(paint: Paint): string {
  switch (paint.type) {
    case 'solid':
      return colorToHex(paint.color)
    case 'linear-gradient':
      return 'Linear'
    case 'radial-gradient':
      return 'Radial'
    case 'angular-gradient':
      return 'Angular'
    case 'diamond-gradient':
      return 'Diamond'
    case 'image':
      return 'Image'
  }
}

// ---------------------------------------------------------------------------
// Placement from the panel
// ---------------------------------------------------------------------------

export type PlacementField = 'x' | 'y' | 'width' | 'height' | 'rotation'

function sceneNode(scene: Scene, id: NodeId): SceneNode | null {
  const node = scene.get(id)
  return node && node.type !== 'page' ? node : null
}

/**
 * Sets one placement field on every node. X and Y are in the parent's
 * coordinates. Rotation turns each node around its own center. With
 * `keepRatio`, width and height change together.
 */
export function setPlacement(scene: Scene, ids: Iterable<NodeId>, key: PlacementField, value: number, opts: { keepRatio?: boolean } = {}): Patches {
  const patches: Patches = new Map()
  for (const id of ids) {
    const node = sceneNode(scene, id)
    if (!node) continue
    if (key === 'rotation') {
      const center = applyCenter(scene, id, node)
      const turned = rotateNodes(scene, [id], center, normalizeAngle(value) - node.rotation)
      for (const [k, v] of turned) patches.set(k, v)
      continue
    }
    if (key === 'x' || key === 'y') {
      patches.set(id, { [key]: value })
      continue
    }
    const size = Math.max(0, value)
    const patch: PlacementPatch = { [key]: size }
    if (opts.keepRatio) {
      if (key === 'width' && node.width > 1e-9) patch.height = (node.height * size) / node.width
      if (key === 'height' && node.height > 1e-9) patch.width = (node.width * size) / node.height
    }
    patches.set(id, patch)
  }
  return patches
}

function applyCenter(scene: Scene, id: NodeId, node: SceneNode) {
  const b = boundsOfBox(scene.worldMatrix(id), node.width, node.height)
  return { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 }
}

// ---------------------------------------------------------------------------
// Align and distribute
// ---------------------------------------------------------------------------

export type Alignment = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom'

/**
 * Aligns the nodes' bounds. Several nodes align to their combined bounds;
 * one node aligns to its parent, when the parent is a layer (not the page).
 */
export function alignNodes(scene: Scene, ids: Iterable<NodeId>, align: Alignment): Patches {
  const list = topLevel(scene, ids).filter((id) => !scene.isLocked(id))
  const patches: Patches = new Map()
  if (list.length === 0) return patches
  let target: Rect | null = null
  if (list.length === 1) {
    const parent = scene.parentOf(list[0])
    if (parent && scene.get(parent)?.type !== 'page') target = scene.worldBounds(parent)
  } else {
    target = union(list.map((id) => scene.worldBounds(id)))
  }
  if (!target) return patches
  for (const id of list) {
    const b = scene.worldBounds(id)
    let dx = 0
    let dy = 0
    if (align === 'left') dx = target.minX - b.minX
    if (align === 'right') dx = target.maxX - b.maxX
    if (align === 'center') dx = (target.minX + target.maxX) / 2 - (b.minX + b.maxX) / 2
    if (align === 'top') dy = target.minY - b.minY
    if (align === 'bottom') dy = target.maxY - b.maxY
    if (align === 'middle') dy = (target.minY + target.maxY) / 2 - (b.minY + b.maxY) / 2
    if (Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9) continue
    for (const [k, v] of moveNodes(scene, [id], { x: dx, y: dy })) patches.set(k, v)
  }
  return patches
}

/**
 * Spaces three or more nodes evenly between the outermost two, so the gaps
 * between neighbours are equal.
 */
export function distributeNodes(scene: Scene, ids: Iterable<NodeId>, axis: 'horizontal' | 'vertical'): Patches {
  const list = topLevel(scene, ids).filter((id) => !scene.isLocked(id))
  const patches: Patches = new Map()
  if (list.length < 3) return patches
  const h = axis === 'horizontal'
  const items = list
    .map((id) => {
      const b = scene.worldBounds(id)
      return { id, min: h ? b.minX : b.minY, size: h ? b.maxX - b.minX : b.maxY - b.minY }
    })
    .sort((a, b) => a.min - b.min || a.size - b.size)
  const first = items[0]
  const end = Math.max(...items.map((i) => i.min + i.size))
  const total = items.reduce((sum, i) => sum + i.size, 0)
  const gap = (end - first.min - total) / (items.length - 1)
  let at = first.min
  for (const item of items) {
    const d = at - item.min
    if (Math.abs(d) > 1e-9) for (const [k, v] of moveNodes(scene, [item.id], h ? { x: d, y: 0 } : { x: 0, y: d })) patches.set(k, v)
    at += item.size + gap
  }
  return patches
}

function union(rects: Rect[]): Rect {
  return rects.reduce((a, b) => ({
    minX: Math.min(a.minX, b.minX),
    minY: Math.min(a.minY, b.minY),
    maxX: Math.max(a.maxX, b.maxX),
    maxY: Math.max(a.maxY, b.maxY),
  }))
}
