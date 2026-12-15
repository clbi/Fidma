/**
 * Pure vector network editing (E-06): bounds and normalization, converting
 * outlines to networks, moving and deleting vertices, setting tangents.
 * Coordinates are the node's own (D-01: 0,0 is the node's top left).
 */
import { bezierBounds, unionRects, type Bezier, type Rect, type Shape } from '../canvas'
import type { Vec2, VectorNetwork, VectorSegment } from '../doc/schema.ts'

const ZERO: Vec2 = { x: 0, y: 0 }

export function segmentBezier(net: VectorNetwork, seg: VectorSegment): Bezier | null {
  const a = net.vertices[seg.start]
  const b = net.vertices[seg.end]
  if (!a || !b) return null
  return [
    { x: a.x, y: a.y },
    { x: a.x + seg.tangentStart.x, y: a.y + seg.tangentStart.y },
    { x: b.x + seg.tangentEnd.x, y: b.y + seg.tangentEnd.y },
    { x: b.x, y: b.y },
  ]
}

/** Exact bounds of the network's curves and vertices; null when it is empty. */
export function networkBounds(net: VectorNetwork): Rect | null {
  const rects: Rect[] = net.vertices.map((v) => ({ minX: v.x, minY: v.y, maxX: v.x, maxY: v.y }))
  for (const seg of net.segments) {
    const b = segmentBezier(net, seg)
    if (b) rects.push(bezierBounds(b))
  }
  return unionRects(rects)
}

export function translateNetwork(net: VectorNetwork, d: Vec2): VectorNetwork {
  return { ...net, vertices: net.vertices.map((v) => ({ ...v, x: v.x + d.x, y: v.y + d.y })) }
}

/** Scales the network around 0,0, tangents included. */
export function scaleNetwork(net: VectorNetwork, sx: number, sy: number): VectorNetwork {
  const scale = (v: Vec2): Vec2 => ({ x: v.x * sx, y: v.y * sy })
  return {
    ...net,
    vertices: net.vertices.map((v) => ({ ...v, x: v.x * sx, y: v.y * sy })),
    segments: net.segments.map((s) => ({ ...s, tangentStart: scale(s.tangentStart), tangentEnd: scale(s.tangentEnd) })),
  }
}

/**
 * Moves the network so its bounds start at 0,0. Returns the moved network,
 * where its old 0,0 went (`offset`, to add to the node position) and its size.
 */
export function normalizeNetwork(net: VectorNetwork): { net: VectorNetwork; offset: Vec2; width: number; height: number } {
  const b = networkBounds(net)
  if (!b) return { net, offset: ZERO, width: 0, height: 0 }
  return {
    net: translateNetwork(net, { x: -b.minX, y: -b.minY }),
    offset: { x: b.minX, y: b.minY },
    width: b.maxX - b.minX,
    height: b.maxY - b.minY,
  }
}

const same = (a: Vec2, b: Vec2) => Math.abs(a.x - b.x) < 1e-9 && Math.abs(a.y - b.y) < 1e-9

/** An outline (e.g. from `nodeShape`) as a network: one loop per closed contour. */
export function shapeToNetwork(shape: Shape): VectorNetwork {
  const net: VectorNetwork = { vertices: [], segments: [], regions: [] }
  const loops: number[][] = []
  for (const contour of shape.contours) {
    if (contour.segments.length === 0) continue
    const first = net.vertices.length
    net.vertices.push({ x: contour.start.x, y: contour.start.y })
    const loop: number[] = []
    contour.segments.forEach((b, i) => {
      const last = i === contour.segments.length - 1
      const closesHere = contour.closed && last && same(b[3], contour.start)
      const start = net.vertices.length - 1
      let end: number
      if (closesHere) end = first
      else {
        net.vertices.push({ x: b[3].x, y: b[3].y })
        end = net.vertices.length - 1
      }
      loop.push(net.segments.length)
      net.segments.push({
        start,
        end,
        tangentStart: { x: b[1].x - b[0].x, y: b[1].y - b[0].y },
        tangentEnd: { x: b[2].x - b[3].x, y: b[2].y - b[3].y },
      })
    })
    if (contour.closed) {
      const lastVertex = net.vertices.length - 1
      if (net.segments[loop.at(-1)!].end !== first) {
        // The contour closes with an implied straight line.
        loop.push(net.segments.length)
        net.segments.push({ start: lastVertex, end: first, tangentStart: ZERO, tangentEnd: ZERO })
      }
      loops.push(loop)
    }
  }
  if (loops.length > 0 && shape.closed) net.regions.push({ windingRule: shape.fillRule, loops })
  return net
}

/** Moves vertices by a delta; their tangents move with them. */
export function moveVertices(net: VectorNetwork, ids: Iterable<number>, d: Vec2): VectorNetwork {
  const set = new Set(ids)
  return { ...net, vertices: net.vertices.map((v, i) => (set.has(i) ? { ...v, x: v.x + d.x, y: v.y + d.y } : v)) }
}

/** A tangent handle: the side of one segment at one vertex. */
export interface TangentRef {
  segment: number
  side: 'start' | 'end'
}

/** The tangent handles at a vertex. */
export function tangentsAt(net: VectorNetwork, vertex: number): TangentRef[] {
  const out: TangentRef[] = []
  net.segments.forEach((s, i) => {
    if (s.start === vertex) out.push({ segment: i, side: 'start' })
    if (s.end === vertex) out.push({ segment: i, side: 'end' })
  })
  return out
}

export function tangentOf(net: VectorNetwork, t: TangentRef): Vec2 {
  const s = net.segments[t.segment]
  return t.side === 'start' ? s.tangentStart : s.tangentEnd
}

export function vertexOf(net: VectorNetwork, t: TangentRef): number {
  const s = net.segments[t.segment]
  return t.side === 'start' ? s.start : s.end
}

/**
 * Sets a tangent. With `mirror`, the opposite tangent at a vertex joining
 * exactly two segments gets the same length and the opposite direction.
 */
export function setTangent(net: VectorNetwork, t: TangentRef, value: Vec2, mirror: boolean): VectorNetwork {
  const segments = net.segments.map((s) => ({ ...s }))
  const write = (ref: TangentRef, v: Vec2) => {
    if (ref.side === 'start') segments[ref.segment].tangentStart = { ...v }
    else segments[ref.segment].tangentEnd = { ...v }
  }
  write(t, value)
  if (mirror) {
    const others = tangentsAt(net, vertexOf(net, t)).filter((o) => !(o.segment === t.segment && o.side === t.side))
    if (others.length === 1) write(others[0], { x: -value.x, y: -value.y })
  }
  return { ...net, segments }
}

/**
 * Deletes vertices. A deleted vertex joining exactly two segments is
 * bridged by one segment, so a path stays connected; loops follow.
 */
export function deleteVertices(net: VectorNetwork, ids: Iterable<number>): VectorNetwork {
  let segments: Array<VectorSegment | null> = net.segments.map((s) => ({ ...s }))
  let loops = net.regions.map((r) => r.loops.map((l) => [...l]))
  const doomed = new Set(ids)
  for (const v of doomed) {
    const touching = segments.map((s, i) => (s && (s.start === v || s.end === v) ? i : -1)).filter((i) => i >= 0)
    if (touching.length === 2) {
      const [i, j] = touching
      const a = segments[i]!
      const b = segments[j]!
      // Orient so that a ends at v and b starts at v.
      const into = a.end === v ? a : flip(a)
      const out = b.start === v ? b : flip(b)
      if (into.start !== out.end && !doomed.has(into.start) && !doomed.has(out.end)) {
        segments[i] = { start: into.start, end: out.end, tangentStart: into.tangentStart, tangentEnd: out.tangentEnd }
        segments[j] = null
        loops = loops.map((r) => r.map((l) => l.filter((s) => s !== j)))
        continue
      }
    }
    for (const i of touching) segments[i] = null
    loops = loops.map((r) => r.filter((l) => !l.some((s) => touching.includes(s))))
  }
  // Renumber vertices and segments.
  const vertexMap = new Map<number, number>()
  const vertices = net.vertices.filter((_, i) => {
    if (doomed.has(i)) return false
    vertexMap.set(i, vertexMap.size)
    return true
  })
  const segmentMap = new Map<number, number>()
  const kept: VectorSegment[] = []
  segments.forEach((s, i) => {
    if (!s) return
    segmentMap.set(i, kept.length)
    kept.push({ ...s, start: vertexMap.get(s.start)!, end: vertexMap.get(s.end)! })
  })
  segments = []
  const regions = net.regions
    .map((r, ri) => ({ ...r, loops: loops[ri].filter((l) => l.length > 0).map((l) => l.map((s) => segmentMap.get(s)!)) }))
    .filter((r) => r.loops.length > 0)
  return { vertices, segments: kept, regions }
}

function flip(s: VectorSegment): VectorSegment {
  return { start: s.end, end: s.start, tangentStart: s.tangentEnd, tangentEnd: s.tangentStart }
}
