/**
 * SVG to Fidma nodes (D-06): pasting SVG markup gives a frame the size of
 * the SVG with one vector node per shape. Supported: path, rect, circle,
 * ellipse, line, polyline and polygon; nested groups and transforms; fill,
 * stroke, stroke-width, opacities and fill-rule from attributes or the style
 * attribute. Gradients, text, images, masks and CSS classes are skipped.
 */
import { bezierBounds } from '../canvas/geometry.ts'
import { IDENTITY, applyToPoint, multiply, type Matrix } from '../canvas/math.ts'
import type { ClipboardData } from './clipboard.ts'
import {
  SCHEMA_VERSION,
  createNode,
  indexesBetween,
  newNodeId,
  solid,
  type Color,
  type Paint,
  type SceneNode,
  type Vec2,
  type VectorNetwork,
  type WindingRule,
} from './schema.ts'

/** A path as subpaths of cubic segments in absolute coordinates. */
interface Subpath {
  start: Vec2
  /** Each segment: control 1, control 2, end. */
  segments: [Vec2, Vec2, Vec2][]
  closed: boolean
}

interface Style {
  fill: Color | null
  stroke: Color | null
  strokeWidth: number
  opacity: number
  fillOpacity: number
  strokeOpacity: number
  fillRule: WindingRule
}

const DEFAULT_STYLE: Style = {
  fill: { r: 0, g: 0, b: 0, a: 1 },
  stroke: null,
  strokeWidth: 1,
  opacity: 1,
  fillOpacity: 1,
  strokeOpacity: 1,
  fillRule: 'nonzero',
}

/** Parses SVG markup into clipboard data; null when it is not usable SVG. */
export function parseSvg(text: string): ClipboardData | null {
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml')
  const svg = doc.documentElement
  if (!svg || svg.nodeName.toLowerCase() !== 'svg' || doc.getElementsByTagName('parsererror').length > 0) return null

  const viewBox = (svg.getAttribute('viewBox') ?? '').trim().split(/[\s,]+/).map(Number)
  const hasViewBox = viewBox.length === 4 && viewBox.every(Number.isFinite) && viewBox[2] > 0 && viewBox[3] > 0
  const width = length(svg.getAttribute('width')) ?? (hasViewBox ? viewBox[2] : 100)
  const height = length(svg.getAttribute('height')) ?? (hasViewBox ? viewBox[3] : 100)
  let root: Matrix = IDENTITY
  if (hasViewBox) {
    // preserveAspectRatio is treated as "none": the viewBox fills the frame.
    root = multiply([width / viewBox[2], 0, 0, height / viewBox[3], 0, 0], [1, 0, 0, 1, -viewBox[0], -viewBox[1]])
  }

  const frameId = newNodeId()
  const children: SceneNode[] = []
  walk(svg, root, DEFAULT_STYLE, (shape, style, name) => {
    const vector = toVector(shape, style, frameId, name)
    if (vector) children.push(vector)
  })
  const indexes = indexesBetween(null, null, children.length)
  children.forEach((c, i) => (c.index = indexes[i]))

  const frame = createNode('frame', {
    id: frameId,
    parentId: 'clipboard',
    index: 'a0',
    name: svg.getAttribute('id') || 'SVG',
    width,
    height,
    fills: [],
    clipsContent: false,
  })
  return {
    fidma: 1,
    schemaVersion: SCHEMA_VERSION,
    sourceFileId: null,
    sourceParentId: null,
    roots: [frameId],
    nodes: [frame, ...children],
  }
}

function walk(el: Element, matrix: Matrix, parentStyle: Style, emit: (shape: Subpath[], style: Style, name: string) => void) {
  for (const child of Array.from(el.children)) {
    const tag = child.localName.toLowerCase()
    if (['defs', 'clippath', 'mask', 'symbol', 'style', 'title', 'desc', 'metadata', 'lineargradient', 'radialgradient', 'pattern', 'text', 'image'].includes(tag)) {
      continue
    }
    if (attr(child, 'display') === 'none' || attr(child, 'visibility') === 'hidden') continue
    const m = multiply(matrix, parseTransform(child.getAttribute('transform') ?? ''))
    const style = readStyle(child, parentStyle)
    if (tag === 'g' || tag === 'svg' || tag === 'a') {
      walk(child, m, style, emit)
      continue
    }
    const shape = shapeOf(child, tag)
    if (shape.length === 0) continue
    emit(transformSubpaths(shape, m), { ...style, strokeWidth: style.strokeWidth * scaleOf(m) }, child.getAttribute('id') || tag)
  }
}

// ---------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------

function num(el: Element, name: string, fallback = 0): number {
  return length(el.getAttribute(name)) ?? fallback
}

function length(value: string | null): number | null {
  if (value === null) return null
  const n = Number.parseFloat(value)
  return Number.isFinite(n) && !value.trim().endsWith('%') ? n : null
}

const KAPPA = 0.5522847498

function ellipseSubpath(cx: number, cy: number, rx: number, ry: number): Subpath {
  const kx = rx * KAPPA
  const ky = ry * KAPPA
  return {
    start: { x: cx + rx, y: cy },
    segments: [
      [{ x: cx + rx, y: cy + ky }, { x: cx + kx, y: cy + ry }, { x: cx, y: cy + ry }],
      [{ x: cx - kx, y: cy + ry }, { x: cx - rx, y: cy + ky }, { x: cx - rx, y: cy }],
      [{ x: cx - rx, y: cy - ky }, { x: cx - kx, y: cy - ry }, { x: cx, y: cy - ry }],
      [{ x: cx + kx, y: cy - ry }, { x: cx + rx, y: cy - ky }, { x: cx + rx, y: cy }],
    ],
    closed: true,
  }
}

function line(a: Vec2, b: Vec2): [Vec2, Vec2, Vec2] {
  return [{ ...a }, { ...b }, { ...b }]
}

function polySubpath(points: Vec2[], closed: boolean): Subpath[] {
  if (points.length < 2) return []
  const segments: [Vec2, Vec2, Vec2][] = []
  for (let i = 1; i < points.length; i++) segments.push(line(points[i - 1], points[i]))
  return [{ start: points[0], segments, closed }]
}

function shapeOf(el: Element, tag: string): Subpath[] {
  switch (tag) {
    case 'path':
      return parsePath(el.getAttribute('d') ?? '')
    case 'rect': {
      const x = num(el, 'x')
      const y = num(el, 'y')
      const w = num(el, 'width')
      const h = num(el, 'height')
      if (w <= 0 || h <= 0) return []
      let rx = length(el.getAttribute('rx'))
      let ry = length(el.getAttribute('ry'))
      rx = Math.min(rx ?? ry ?? 0, w / 2)
      ry = Math.min(ry ?? rx, h / 2)
      if (rx <= 0 || ry <= 0) {
        return polySubpath([{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }], true)
      }
      // Rounded rectangle from arcs.
      return parsePath(
        `M${x + rx},${y}H${x + w - rx}A${rx},${ry} 0 0 1 ${x + w},${y + ry}V${y + h - ry}` +
          `A${rx},${ry} 0 0 1 ${x + w - rx},${y + h}H${x + rx}A${rx},${ry} 0 0 1 ${x},${y + h - ry}` +
          `V${y + ry}A${rx},${ry} 0 0 1 ${x + rx},${y}Z`,
      )
    }
    case 'circle': {
      const r = num(el, 'r')
      return r > 0 ? [ellipseSubpath(num(el, 'cx'), num(el, 'cy'), r, r)] : []
    }
    case 'ellipse': {
      const rx = num(el, 'rx')
      const ry = num(el, 'ry')
      return rx > 0 && ry > 0 ? [ellipseSubpath(num(el, 'cx'), num(el, 'cy'), rx, ry)] : []
    }
    case 'line':
      return polySubpath([{ x: num(el, 'x1'), y: num(el, 'y1') }, { x: num(el, 'x2'), y: num(el, 'y2') }], false)
    case 'polyline':
    case 'polygon': {
      const n = (el.getAttribute('points') ?? '').trim().split(/[\s,]+/).filter(Boolean).map(Number)
      const points: Vec2[] = []
      for (let i = 0; i + 1 < n.length; i += 2) points.push({ x: n[i], y: n[i + 1] })
      return polySubpath(points, tag === 'polygon')
    }
  }
  return []
}

/** Parses path data into cubic subpaths (arcs and quadratics converted). */
export function parsePath(d: string): Subpath[] {
  const tokens = d.match(/[a-zA-Z]|[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g) ?? []
  const out: Subpath[] = []
  let i = 0
  let cmd = ''
  let cur: Vec2 = { x: 0, y: 0 }
  let sub: Subpath | null = null
  let lastCubic: Vec2 | null = null
  let lastQuad: Vec2 | null = null
  const isCmd = (t: string | undefined) => t !== undefined && /[a-zA-Z]/.test(t)
  const next = () => Number(tokens[i++])
  const flag = () => {
    // Arc flags may be written without separators ("a1 1 0 01 1 1").
    const t = tokens[i]
    if (t.length > 1 && (t[0] === '0' || t[0] === '1') && !t.startsWith('0.') && !t.startsWith('1.')) {
      tokens[i] = t.slice(1)
      return Number(t[0])
    }
    i++
    return Number(t)
  }
  const ensure = () => {
    if (!sub) {
      sub = { start: { ...cur }, segments: [], closed: false }
      out.push(sub)
    }
    return sub
  }
  const cubic = (c1: Vec2, c2: Vec2, end: Vec2) => {
    ensure().segments.push([c1, c2, end])
    cur = end
  }

  while (i < tokens.length) {
    if (isCmd(tokens[i])) cmd = tokens[i++]
    else if (!cmd) break
    const rel = cmd === cmd.toLowerCase()
    const base = rel ? cur : { x: 0, y: 0 }
    const pt = (): Vec2 => {
      const x = next()
      const y = next()
      return { x: base.x + x, y: base.y + y }
    }
    const upper = cmd.toUpperCase()
    let cubicCtrl: Vec2 | null = null
    let quadCtrl: Vec2 | null = null
    switch (upper) {
      case 'M': {
        const p = pt()
        sub = { start: p, segments: [], closed: false }
        out.push(sub)
        cur = p
        cmd = rel ? 'l' : 'L'
        break
      }
      case 'L': {
        const p = pt()
        cubic({ ...cur }, p, p)
        break
      }
      case 'H': {
        const x = next() + (rel ? cur.x : 0)
        const p = { x, y: cur.y }
        cubic({ ...cur }, p, p)
        break
      }
      case 'V': {
        const y = next() + (rel ? cur.y : 0)
        const p = { x: cur.x, y }
        cubic({ ...cur }, p, p)
        break
      }
      case 'C': {
        const c1 = pt()
        const c2 = pt()
        const p = pt()
        cubic(c1, c2, p)
        cubicCtrl = c2
        break
      }
      case 'S': {
        const c1 = lastCubic ? { x: 2 * cur.x - lastCubic.x, y: 2 * cur.y - lastCubic.y } : { ...cur }
        const c2 = pt()
        const p = pt()
        cubic(c1, c2, p)
        cubicCtrl = c2
        break
      }
      case 'Q':
      case 'T': {
        const q: Vec2 = upper === 'Q' ? pt() : lastQuad ? { x: 2 * cur.x - lastQuad.x, y: 2 * cur.y - lastQuad.y } : { ...cur }
        const p = pt()
        const from = cur
        cubic(
          { x: from.x + (2 / 3) * (q.x - from.x), y: from.y + (2 / 3) * (q.y - from.y) },
          { x: p.x + (2 / 3) * (q.x - p.x), y: p.y + (2 / 3) * (q.y - p.y) },
          p,
        )
        quadCtrl = q
        break
      }
      case 'A': {
        const rx = Math.abs(next())
        const ry = Math.abs(next())
        const rot = next()
        const large = flag()
        const sweep = flag()
        const p = pt()
        for (const seg of arcToCubics(cur, rx, ry, rot, large === 1, sweep === 1, p)) cubic(seg[0], seg[1], seg[2])
        cur = p
        break
      }
      case 'Z': {
        const s = sub as Subpath | null
        if (s) {
          s.closed = true
          cur = { ...s.start }
        }
        sub = null
        break
      }
      default:
        return out
    }
    lastCubic = cubicCtrl
    lastQuad = quadCtrl
    if (tokens.length > 0 && Number.isNaN(cur.x)) break
  }
  return out.filter((s) => s.segments.length > 0)
}

/** SVG arc to cubic Béziers (endpoint parameterization, SVG spec F.6). */
function arcToCubics(from: Vec2, rx: number, ry: number, angle: number, large: boolean, sweep: boolean, to: Vec2): [Vec2, Vec2, Vec2][] {
  if (rx === 0 || ry === 0 || (from.x === to.x && from.y === to.y)) return [line(from, to)]
  const phi = (angle * Math.PI) / 180
  const cos = Math.cos(phi)
  const sin = Math.sin(phi)
  const dx = (from.x - to.x) / 2
  const dy = (from.y - to.y) / 2
  const x1 = cos * dx + sin * dy
  const y1 = -sin * dx + cos * dy
  const lambda = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry)
  if (lambda > 1) {
    rx *= Math.sqrt(lambda)
    ry *= Math.sqrt(lambda)
  }
  const num = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1
  const den = rx * rx * y1 * y1 + ry * ry * x1 * x1
  const coef = (large !== sweep ? 1 : -1) * Math.sqrt(Math.max(0, num / den))
  const cx1 = (coef * rx * y1) / ry
  const cy1 = (-coef * ry * x1) / rx
  const cx = cos * cx1 - sin * cy1 + (from.x + to.x) / 2
  const cy = sin * cx1 + cos * cy1 + (from.y + to.y) / 2
  const ang = (ux: number, uy: number, vx: number, vy: number) => {
    const a = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy)
    return a
  }
  const theta1 = ang(1, 0, (x1 - cx1) / rx, (y1 - cy1) / ry)
  let delta = ang((x1 - cx1) / rx, (y1 - cy1) / ry, (-x1 - cx1) / rx, (-y1 - cy1) / ry)
  if (!sweep && delta > 0) delta -= 2 * Math.PI
  if (sweep && delta < 0) delta += 2 * Math.PI
  const parts = Math.max(1, Math.ceil(Math.abs(delta) / (Math.PI / 2) - 1e-9))
  const step = delta / parts
  const k = (4 / 3) * Math.tan(step / 4)
  const point = (t: number): Vec2 => ({
    x: cx + rx * Math.cos(t) * cos - ry * Math.sin(t) * sin,
    y: cy + rx * Math.cos(t) * sin + ry * Math.sin(t) * cos,
  })
  const deriv = (t: number): Vec2 => ({
    x: -rx * Math.sin(t) * cos - ry * Math.cos(t) * sin,
    y: -rx * Math.sin(t) * sin + ry * Math.cos(t) * cos,
  })
  const out: [Vec2, Vec2, Vec2][] = []
  let t = theta1
  for (let p = 0; p < parts; p++) {
    const t2 = t + step
    const a = point(t)
    const b = point(t2)
    const da = deriv(t)
    const db = deriv(t2)
    out.push([{ x: a.x + k * da.x, y: a.y + k * da.y }, { x: b.x - k * db.x, y: b.y - k * db.y }, b])
    t = t2
  }
  out[out.length - 1][2] = { ...to }
  return out
}

// ---------------------------------------------------------------------------
// Transforms
// ---------------------------------------------------------------------------

/** Parses an SVG transform list into one matrix. */
export function parseTransform(value: string): Matrix {
  let m: Matrix = IDENTITY
  const re = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g
  let match: RegExpExecArray | null
  while ((match = re.exec(value))) {
    const a = match[2].trim().split(/[\s,]+/).filter(Boolean).map(Number)
    let t: Matrix = IDENTITY
    switch (match[1]) {
      case 'matrix':
        if (a.length === 6) t = [a[0], a[1], a[2], a[3], a[4], a[5]]
        break
      case 'translate':
        t = [1, 0, 0, 1, a[0] ?? 0, a[1] ?? 0]
        break
      case 'scale':
        t = [a[0] ?? 1, 0, 0, a[1] ?? a[0] ?? 1, 0, 0]
        break
      case 'rotate': {
        const r = ((a[0] ?? 0) * Math.PI) / 180
        const c = Math.cos(r)
        const s = Math.sin(r)
        t = [c, s, -s, c, 0, 0]
        if (a.length === 3) t = multiply(multiply([1, 0, 0, 1, a[1], a[2]], t), [1, 0, 0, 1, -a[1], -a[2]])
        break
      }
      case 'skewX':
        t = [1, 0, Math.tan(((a[0] ?? 0) * Math.PI) / 180), 1, 0, 0]
        break
      case 'skewY':
        t = [1, Math.tan(((a[0] ?? 0) * Math.PI) / 180), 0, 1, 0, 0]
        break
    }
    m = multiply(m, t)
  }
  return m
}

function scaleOf(m: Matrix): number {
  return Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]))
}

function transformSubpaths(paths: Subpath[], m: Matrix): Subpath[] {
  const p = (v: Vec2) => applyToPoint(m, v)
  return paths.map((s) => ({
    start: p(s.start),
    segments: s.segments.map(([a, b, c]) => [p(a), p(b), p(c)] as [Vec2, Vec2, Vec2]),
    closed: s.closed,
  }))
}

// ---------------------------------------------------------------------------
// Style
// ---------------------------------------------------------------------------

function attr(el: Element, name: string): string | null {
  const style = el.getAttribute('style')
  if (style) {
    for (const decl of style.split(';')) {
      const [k, v] = decl.split(':')
      if (k?.trim() === name && v !== undefined) return v.trim()
    }
  }
  return el.getAttribute(name)
}

function readStyle(el: Element, parent: Style): Style {
  const style = { ...parent }
  const fill = attr(el, 'fill')
  if (fill !== null) style.fill = parseColor(fill, parent.fill)
  const stroke = attr(el, 'stroke')
  if (stroke !== null) style.stroke = parseColor(stroke, parent.stroke)
  const sw = length(attr(el, 'stroke-width'))
  if (sw !== null) style.strokeWidth = sw
  const op = length(attr(el, 'opacity'))
  // Group opacity is applied to each shape inside.
  if (op !== null) style.opacity = parent.opacity * op
  const fo = length(attr(el, 'fill-opacity'))
  if (fo !== null) style.fillOpacity = fo
  const so = length(attr(el, 'stroke-opacity'))
  if (so !== null) style.strokeOpacity = so
  const rule = attr(el, 'fill-rule')
  if (rule === 'evenodd' || rule === 'nonzero') style.fillRule = rule
  return style
}

const NAMED: Record<string, string> = {
  black: '#000000',
  white: '#ffffff',
  red: '#ff0000',
  green: '#008000',
  lime: '#00ff00',
  blue: '#0000ff',
  yellow: '#ffff00',
  cyan: '#00ffff',
  aqua: '#00ffff',
  magenta: '#ff00ff',
  fuchsia: '#ff00ff',
  gray: '#808080',
  grey: '#808080',
  silver: '#c0c0c0',
  orange: '#ffa500',
  purple: '#800080',
  navy: '#000080',
  teal: '#008080',
  maroon: '#800000',
  olive: '#808000',
}

/** Parses an SVG paint; null for none. Unknown values (gradients) keep `inherit`. */
export function parseColor(value: string, inherit: Color | null): Color | null {
  const v = value.trim().toLowerCase()
  if (v === 'none' || v === 'transparent') return null
  if (v === 'currentcolor') return { r: 0, g: 0, b: 0, a: 1 }
  const hex = (NAMED[v] ?? v).match(/^#([0-9a-f]{3,8})$/)
  if (hex) {
    let h = hex[1]
    if (h.length === 3 || h.length === 4) h = [...h].map((c) => c + c).join('')
    if (h.length !== 6 && h.length !== 8) return inherit
    const n = (i: number) => parseInt(h.slice(i, i + 2), 16) / 255
    return { r: n(0), g: n(2), b: n(4), a: h.length === 8 ? n(6) : 1 }
  }
  const rgb = v.match(/^rgba?\(([^)]*)\)$/)
  if (rgb) {
    const parts = rgb[1].split(/[\s,/]+/).filter(Boolean)
    const ch = (s: string) => (s.endsWith('%') ? parseFloat(s) / 100 : parseFloat(s) / 255)
    const alpha = parts[3] === undefined ? 1 : parts[3].endsWith('%') ? parseFloat(parts[3]) / 100 : parseFloat(parts[3])
    return { r: ch(parts[0]), g: ch(parts[1]), b: ch(parts[2]), a: alpha }
  }
  return inherit
}

// ---------------------------------------------------------------------------
// Vector nodes
// ---------------------------------------------------------------------------

function toVector(paths: Subpath[], style: Style, parentId: string, name: string): SceneNode | null {
  // Bounds of the curves, to place the node; vertices are relative to it.
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const s of paths) {
    let from = s.start
    for (const [c1, c2, end] of s.segments) {
      const b = bezierBounds([from, c1, c2, end])
      minX = Math.min(minX, b.minX)
      minY = Math.min(minY, b.minY)
      maxX = Math.max(maxX, b.maxX)
      maxY = Math.max(maxY, b.maxY)
      from = end
    }
  }
  if (!Number.isFinite(minX)) return null

  const net: VectorNetwork = { vertices: [], segments: [], regions: [] }
  const loops: number[][] = []
  const rel = (p: Vec2) => ({ x: p.x - minX, y: p.y - minY })
  for (const s of paths) {
    const first = net.vertices.length
    net.vertices.push(rel(s.start))
    const loop: number[] = []
    let from = s.start
    let fromIndex = first
    s.segments.forEach(([c1, c2, end], i) => {
      const last = i === s.segments.length - 1
      const closesOnStart = last && s.closed && samePoint(end, s.start)
      let endIndex = first
      if (!closesOnStart) {
        endIndex = net.vertices.length
        net.vertices.push(rel(end))
      }
      loop.push(net.segments.length)
      net.segments.push({
        start: fromIndex,
        end: endIndex,
        tangentStart: { x: c1.x - from.x, y: c1.y - from.y },
        tangentEnd: { x: c2.x - end.x, y: c2.y - end.y },
      })
      from = end
      fromIndex = endIndex
    })
    if (s.closed && !samePoint(from, s.start)) {
      // Close with a straight segment back to the start.
      loop.push(net.segments.length)
      net.segments.push({
        start: fromIndex,
        end: first,
        tangentStart: { x: 0, y: 0 },
        tangentEnd: { x: 0, y: 0 },
      })
    }
    if (s.closed) loops.push(loop)
  }
  const hasFill = style.fill !== null && loops.length > 0
  if (loops.length > 0) net.regions.push({ windingRule: style.fillRule, loops })

  const fills: Paint[] = hasFill ? [solid(style.fill!, style.fillOpacity)] : []
  const strokes: Paint[] = style.stroke ? [solid(style.stroke, style.strokeOpacity)] : []
  if (fills.length === 0 && strokes.length === 0) return null
  return createNode('vector', {
    id: newNodeId(),
    parentId,
    index: 'a0',
    name,
    x: minX,
    y: minY,
    width: Math.max(maxX - minX, 0.01),
    height: Math.max(maxY - minY, 0.01),
    opacity: style.opacity,
    fills,
    strokes,
    strokeWeight: style.strokeWidth,
    strokeAlign: 'center',
    vectorNetwork: net,
  })
}

function samePoint(a: Vec2, b: Vec2): boolean {
  return Math.hypot(a.x - b.x, a.y - b.y) < 1e-6
}
