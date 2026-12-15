/**
 * A Canvas 2D context that records drawing instead of painting pixels (O-01).
 *
 * The Canvas 2D renderer draws into it exactly as it draws on screen, and the
 * result is a display list of fills, strokes, images and text runs in device
 * coordinates. The SVG and PDF writers turn that list into vector files, so
 * export reuses every rule the renderer knows (paths, paints, clipping,
 * masks, text layout) instead of a second copy of them.
 *
 * Paths are flattened to device coordinates as they are added (as Canvas 2D
 * does), arcs become cubic Béziers. Paint styles keep the transform that was
 * current when they were used, because gradients and patterns are defined in
 * that space. Filters and shadows are not recorded: the renderer draws
 * effects through offscreen layers, which export turns off for vector output.
 */
import { applyToPoint, IDENTITY, invert, multiply, type Matrix } from '../../canvas/math.ts'
import type { Context2D } from '../../canvas/paint2d.ts'
import type { Vec2 } from '../../doc/schema.ts'

export type PathCommand = ['M', number, number] | ['L', number, number] | ['C', number, number, number, number, number, number] | ['Z']

export type FillRule = 'nonzero' | 'evenodd'

/** A colour with channels from 0 to 1. */
export interface Rgba {
  r: number
  g: number
  b: number
  a: number
}

export interface GradientStop {
  offset: number
  color: Rgba
}

/** The kinds of image the renderer draws: decoded images and canvases. */
export type RecordedImage = CanvasImageSource & { width: number; height: number }

export type RecordedStyle =
  | { kind: 'color'; color: Rgba }
  | { kind: 'linear'; coords: [number, number, number, number]; stops: GradientStop[] }
  | { kind: 'radial'; coords: [number, number, number, number, number, number]; stops: GradientStop[] }
  | { kind: 'conic'; angle: number; center: Vec2; stops: GradientStop[] }
  | { kind: 'pattern'; image: RecordedImage; repeat: boolean }

/** A clip region; each clip is inside its parent. Paths are in device coordinates. */
export interface Clip {
  id: number
  path: PathCommand[]
  rule: FillRule
  parent: Clip | null
}

interface Common {
  /** globalAlpha at the time of drawing. */
  alpha: number
  /** CSS blend mode; 'normal' for source-over. */
  blend: string
  clip: Clip | null
}

export interface FillOp extends Common {
  type: 'fill'
  path: PathCommand[]
  rule: FillRule
  style: RecordedStyle
  /** The transform the style is defined in (current when the fill happened). */
  styleMatrix: Matrix
}

export interface StrokeOp extends Common {
  type: 'stroke'
  path: PathCommand[]
  style: RecordedStyle
  styleMatrix: Matrix
  /** In device units. */
  lineWidth: number
  cap: CanvasLineCap
  join: CanvasLineJoin
  miterLimit: number
  /** In device units; empty for a solid line. */
  dash: number[]
}

export interface ImageOp extends Common {
  type: 'image'
  image: RecordedImage
  /** Maps image pixels (0,0)-(width,height) to device coordinates. */
  matrix: Matrix
  width: number
  height: number
}

export interface TextOp extends Common {
  type: 'text'
  text: string
  /** Maps the text's own space (origin on the baseline at the start) to device coordinates. */
  matrix: Matrix
  font: string
  letterSpacing: number
  /** Width as measured when drawn, in text space. */
  width: number
  style: RecordedStyle
  styleMatrix: Matrix
}

export type DrawOp = FillOp | StrokeOp | ImageOp | TextOp

export interface DisplayList {
  width: number
  height: number
  ops: DrawOp[]
}

interface State {
  matrix: Matrix
  fillStyle: string | CanvasGradient | CanvasPattern
  strokeStyle: string | CanvasGradient | CanvasPattern
  lineWidth: number
  lineCap: CanvasLineCap
  lineJoin: CanvasLineJoin
  miterLimit: number
  dash: number[]
  globalAlpha: number
  composite: GlobalCompositeOperation
  filter: string
  font: string
  letterSpacing: string
  textAlign: CanvasTextAlign
  textBaseline: CanvasTextBaseline
  shadowColor: string
  shadowBlur: number
  shadowOffsetX: number
  shadowOffsetY: number
  clip: Clip | null
}

class RecordedGradient {
  readonly stops: GradientStop[] = []
  readonly kind: 'linear' | 'radial' | 'conic'
  readonly args: number[]
  constructor(kind: 'linear' | 'radial' | 'conic', args: number[]) {
    this.kind = kind
    this.args = args
  }
  addColorStop(offset: number, color: string): void {
    const c = parseCssColor(color)
    if (c) this.stops.push({ offset, color: c })
  }
}

class RecordedPattern {
  readonly image: RecordedImage
  readonly repeat: boolean
  constructor(image: RecordedImage, repeat: boolean) {
    this.image = image
    this.repeat = repeat
  }
  setTransform(): void {
    // The renderer places patterns with the context transform instead.
  }
}

/** Parses the colours the renderer writes (rgba(), rgb() and hex). */
export function parseCssColor(css: string): Rgba | null {
  const s = css.trim().toLowerCase()
  const fn = /^rgba?\(([^)]*)\)$/.exec(s)
  if (fn) {
    const parts = fn[1].split(/[\s,/]+/).filter(Boolean).map(Number)
    if (parts.length < 3 || parts.some((n) => Number.isNaN(n))) return null
    return { r: parts[0] / 255, g: parts[1] / 255, b: parts[2] / 255, a: parts.length > 3 ? parts[3] : 1 }
  }
  const hex = /^#([0-9a-f]{3,8})$/.exec(s)
  if (hex) {
    let h = hex[1]
    if (h.length === 3 || h.length === 4) h = [...h].map((ch) => ch + ch).join('')
    const n = (i: number) => parseInt(h.slice(i, i + 2), 16) / 255
    return { r: n(0), g: n(2), b: n(4), a: h.length === 8 ? n(6) : 1 }
  }
  if (s === 'transparent') return { r: 0, g: 0, b: 0, a: 0 }
  if (s === 'white') return { r: 1, g: 1, b: 1, a: 1 }
  if (s === 'black') return { r: 0, g: 0, b: 0, a: 1 }
  return null
}

function matrixOf(m: DOMMatrix2DInit | Matrix): Matrix {
  if (Array.isArray(m)) return m as Matrix
  const d = m as DOMMatrix2DInit
  return [d.a ?? d.m11 ?? 1, d.b ?? d.m12 ?? 0, d.c ?? d.m21 ?? 0, d.d ?? d.m22 ?? 1, d.e ?? d.m41 ?? 0, d.f ?? d.m42 ?? 0]
}

const TAU = Math.PI * 2
/** Distance beyond the export area where coordinates are clamped. */
const FAR = 10000

/** Sweep of a Canvas 2D arc from start to end, following the spec's rules for full turns. */
export function arcSweep(start: number, end: number, ccw: boolean): number {
  if (!ccw && end - start >= TAU) return TAU
  if (ccw && start - end >= TAU) return -TAU
  let sweep = end - start
  if (!ccw) {
    sweep %= TAU
    if (sweep < 0) sweep += TAU
  } else {
    sweep %= TAU
    if (sweep > 0) sweep -= TAU
  }
  return sweep
}

export interface RecorderOptions {
  /** Measures text like the target would; defaults to a rough estimate. */
  measureText?: (text: string, font: string) => number
}

/**
 * The recording context. Pass it to the renderer through a CanvasTarget whose
 * getContext returns it; read `list()` afterwards.
 */
export class RecordingContext {
  readonly canvas: { width: number; height: number }
  private state: State
  private stack: State[] = []
  private path: PathCommand[] = []
  /** Current point and subpath start, in device coordinates. */
  private current: Vec2 | null = null
  private start: Vec2 | null = null
  private ops: DrawOp[] = []
  private clipIds = 0
  private readonly measure: (text: string, font: string) => number

  constructor(width: number, height: number, options: RecorderOptions = {}) {
    this.canvas = { width, height }
    this.measure = options.measureText ?? ((text, font) => text.length * fontSizeOf(font) * 0.55)
    this.state = {
      matrix: IDENTITY,
      fillStyle: '#000000',
      strokeStyle: '#000000',
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      miterLimit: 10,
      dash: [],
      globalAlpha: 1,
      composite: 'source-over',
      filter: 'none',
      font: '10px sans-serif',
      letterSpacing: '0px',
      textAlign: 'start',
      textBaseline: 'alphabetic',
      shadowColor: 'rgba(0, 0, 0, 0)',
      shadowBlur: 0,
      shadowOffsetX: 0,
      shadowOffsetY: 0,
      clip: null,
    }
  }

  /** The recorded drawing. */
  list(): DisplayList {
    return { width: this.canvas.width, height: this.canvas.height, ops: this.ops }
  }

  /** This object typed as the renderer's context. */
  asContext(): Context2D {
    return this as unknown as Context2D
  }

  // --- state -------------------------------------------------------------

  save(): void {
    this.stack.push({ ...this.state, dash: [...this.state.dash] })
  }

  restore(): void {
    const s = this.stack.pop()
    if (s) this.state = s
  }

  setTransform(a?: number | DOMMatrix2DInit, b?: number, c?: number, d?: number, e?: number, f?: number): void {
    if (typeof a === 'number') this.state.matrix = [a, b ?? 0, c ?? 0, d ?? 1, e ?? 0, f ?? 0]
    else this.state.matrix = a ? matrixOf(a) : IDENTITY
  }

  getTransform(): DOMMatrix {
    const [a, b, c, d, e, f] = this.state.matrix
    return { a, b, c, d, e, f, is2D: true } as DOMMatrix
  }

  transform(a: number, b: number, c: number, d: number, e: number, f: number): void {
    this.state.matrix = multiply(this.state.matrix, [a, b, c, d, e, f])
  }

  get fillStyle() {
    return this.state.fillStyle
  }
  set fillStyle(v) {
    this.state.fillStyle = v
  }
  get strokeStyle() {
    return this.state.strokeStyle
  }
  set strokeStyle(v) {
    this.state.strokeStyle = v
  }
  get lineWidth() {
    return this.state.lineWidth
  }
  set lineWidth(v) {
    if (Number.isFinite(v) && v > 0) this.state.lineWidth = v
  }
  get lineCap() {
    return this.state.lineCap
  }
  set lineCap(v) {
    this.state.lineCap = v
  }
  get lineJoin() {
    return this.state.lineJoin
  }
  set lineJoin(v) {
    this.state.lineJoin = v
  }
  get miterLimit() {
    return this.state.miterLimit
  }
  set miterLimit(v) {
    this.state.miterLimit = v
  }
  get globalAlpha() {
    return this.state.globalAlpha
  }
  set globalAlpha(v) {
    if (Number.isFinite(v) && v >= 0 && v <= 1) this.state.globalAlpha = v
  }
  get globalCompositeOperation() {
    return this.state.composite
  }
  set globalCompositeOperation(v) {
    this.state.composite = v
  }
  get filter() {
    return this.state.filter
  }
  set filter(v) {
    this.state.filter = v
  }
  get font() {
    return this.state.font
  }
  set font(v) {
    this.state.font = v
  }
  get letterSpacing() {
    return this.state.letterSpacing
  }
  set letterSpacing(v) {
    this.state.letterSpacing = v
  }
  get textAlign() {
    return this.state.textAlign
  }
  set textAlign(v) {
    this.state.textAlign = v
  }
  get textBaseline() {
    return this.state.textBaseline
  }
  set textBaseline(v) {
    this.state.textBaseline = v
  }
  get shadowColor() {
    return this.state.shadowColor
  }
  set shadowColor(v) {
    this.state.shadowColor = v
  }
  get shadowBlur() {
    return this.state.shadowBlur
  }
  set shadowBlur(v) {
    this.state.shadowBlur = v
  }
  get shadowOffsetX() {
    return this.state.shadowOffsetX
  }
  set shadowOffsetX(v) {
    this.state.shadowOffsetX = v
  }
  get shadowOffsetY() {
    return this.state.shadowOffsetY
  }
  set shadowOffsetY(v) {
    this.state.shadowOffsetY = v
  }

  setLineDash(segments: number[]): void {
    if (segments.some((n) => !Number.isFinite(n) || n < 0)) return
    this.state.dash = segments.length % 2 === 1 ? [...segments, ...segments] : [...segments]
  }

  // --- paths -------------------------------------------------------------

  beginPath(): void {
    this.path = []
    this.current = null
    this.start = null
  }

  /**
   * Device point of a local point. Far away points (the renderer uses a huge
   * rectangle to clip outside strokes) are pulled in, because SVG viewers
   * and PDF readers lose precision on them.
   */
  private toDevice(x: number, y: number): Vec2 {
    const p = applyToPoint(this.state.matrix, { x, y })
    const limit = FAR + Math.max(this.canvas.width, this.canvas.height)
    return { x: Math.max(-limit, Math.min(limit, p.x)), y: Math.max(-limit, Math.min(limit, p.y)) }
  }

  moveTo(x: number, y: number): void {
    const p = this.toDevice(x, y)
    this.path.push(['M', p.x, p.y])
    this.current = p
    this.start = p
  }

  lineTo(x: number, y: number): void {
    if (!this.current) return this.moveTo(x, y)
    const p = this.toDevice(x, y)
    this.path.push(['L', p.x, p.y])
    this.current = p
  }

  bezierCurveTo(x1: number, y1: number, x2: number, y2: number, x: number, y: number): void {
    if (!this.current) this.moveTo(x1, y1)
    const a = this.toDevice(x1, y1)
    const b = this.toDevice(x2, y2)
    const p = this.toDevice(x, y)
    this.path.push(['C', a.x, a.y, b.x, b.y, p.x, p.y])
    this.current = p
  }

  quadraticCurveTo(cx: number, cy: number, x: number, y: number): void {
    const from = this.localCurrent()
    if (!from) return this.moveTo(x, y)
    this.bezierCurveTo(from.x + (2 / 3) * (cx - from.x), from.y + (2 / 3) * (cy - from.y), x + (2 / 3) * (cx - x), y + (2 / 3) * (cy - y), x, y)
  }

  closePath(): void {
    if (!this.current) return
    this.path.push(['Z'])
    this.current = this.start
  }

  rect(x: number, y: number, w: number, h: number): void {
    this.moveTo(x, y)
    this.lineTo(x + w, y)
    this.lineTo(x + w, y + h)
    this.lineTo(x, y + h)
    this.closePath()
    this.moveTo(x, y)
    // The trailing moveTo only sets the current point; drop it from the output.
    this.path.pop()
  }

  arc(x: number, y: number, r: number, start: number, end: number, ccw = false): void {
    this.ellipse(x, y, r, r, 0, start, end, ccw)
  }

  ellipse(x: number, y: number, rx: number, ry: number, rotation: number, start: number, end: number, ccw = false): void {
    if (rx < 0 || ry < 0) throw new RangeError('negative radius')
    const sweep = arcSweep(start, end, ccw)
    const cos = Math.cos(rotation)
    const sin = Math.sin(rotation)
    const at = (t: number): Vec2 => {
      const px = rx * Math.cos(t)
      const py = ry * Math.sin(t)
      return { x: x + px * cos - py * sin, y: y + px * sin + py * cos }
    }
    const d = (t: number): Vec2 => {
      const px = -rx * Math.sin(t)
      const py = ry * Math.cos(t)
      return { x: px * cos - py * sin, y: px * sin + py * cos }
    }
    const p0 = at(start)
    if (this.current) this.lineTo(p0.x, p0.y)
    else this.moveTo(p0.x, p0.y)
    if (sweep === 0) return
    const n = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-9))
    const step = sweep / n
    const k = (4 / 3) * Math.tan(step / 4)
    let t = start
    for (let i = 0; i < n; i++) {
      const t1 = t + step
      const a = at(t)
      const b = at(t1)
      const da = d(t)
      const db = d(t1)
      this.bezierCurveTo(a.x + k * da.x, a.y + k * da.y, b.x - k * db.x, b.y - k * db.y, b.x, b.y)
      t = t1
    }
  }

  /** The current point in the current (local) coordinates. */
  private localCurrent(): Vec2 | null {
    if (!this.current) return null
    const inv = invert(this.state.matrix)
    return inv ? applyToPoint(inv, this.current) : null
  }

  arcTo(x1: number, y1: number, x2: number, y2: number, r: number): void {
    const p0 = this.localCurrent()
    if (!p0) return this.moveTo(x1, y1)
    const v1 = { x: p0.x - x1, y: p0.y - y1 }
    const v2 = { x: x2 - x1, y: y2 - y1 }
    const l1 = Math.hypot(v1.x, v1.y)
    const l2 = Math.hypot(v2.x, v2.y)
    const cross = v1.x * v2.y - v1.y * v2.x
    if (r <= 0 || l1 === 0 || l2 === 0 || Math.abs(cross) < 1e-9 * l1 * l2) return this.lineTo(x1, y1)
    const angle = Math.acos(Math.max(-1, Math.min(1, (v1.x * v2.x + v1.y * v2.y) / (l1 * l2))))
    const dist = r / Math.tan(angle / 2)
    const t1 = { x: x1 + (v1.x / l1) * dist, y: y1 + (v1.y / l1) * dist }
    const t2 = { x: x1 + (v2.x / l2) * dist, y: y1 + (v2.y / l2) * dist }
    // The centre is on the bisector, r away from both tangent points.
    const bis = { x: v1.x / l1 + v2.x / l2, y: v1.y / l1 + v2.y / l2 }
    const bl = Math.hypot(bis.x, bis.y)
    const cd = Math.hypot(dist, r)
    const c = { x: x1 + (bis.x / bl) * cd, y: y1 + (bis.y / bl) * cd }
    const a0 = Math.atan2(t1.y - c.y, t1.x - c.x)
    const a1 = Math.atan2(t2.y - c.y, t2.x - c.x)
    this.lineTo(t1.x, t1.y)
    this.arc(c.x, c.y, r, a0, a1, cross > 0)
  }

  // --- drawing -----------------------------------------------------------

  private common(): Common {
    const blend = this.state.composite === 'source-over' ? 'normal' : this.state.composite
    return { alpha: this.state.globalAlpha, blend, clip: this.state.clip }
  }

  private recordStyle(style: string | CanvasGradient | CanvasPattern): RecordedStyle | null {
    if (typeof style === 'string') {
      const color = parseCssColor(style)
      return color && color.a > 0 ? { kind: 'color', color } : null
    }
    if (style instanceof RecordedGradient) {
      const stops = [...style.stops].sort((a, b) => a.offset - b.offset)
      if (stops.length === 0) return null
      const a = style.args
      if (style.kind === 'linear') return { kind: 'linear', coords: [a[0], a[1], a[2], a[3]], stops }
      if (style.kind === 'radial') return { kind: 'radial', coords: [a[0], a[1], a[2], a[3], a[4], a[5]], stops }
      return { kind: 'conic', angle: a[0], center: { x: a[1], y: a[2] }, stops }
    }
    if (style instanceof RecordedPattern) return { kind: 'pattern', image: style.image, repeat: style.repeat }
    return null
  }

  fill(a?: unknown, b?: unknown): void {
    if (typeof a === 'object' && a !== null) return // Path2D fills are not used by the renderer.
    const rule: FillRule = (a ?? b) === 'evenodd' ? 'evenodd' : 'nonzero'
    const style = this.recordStyle(this.state.fillStyle)
    if (!style || this.path.length === 0) return
    this.ops.push({ type: 'fill', path: [...this.path], rule, style, styleMatrix: this.state.matrix, ...this.common() })
  }

  stroke(): void {
    const style = this.recordStyle(this.state.strokeStyle)
    if (!style || this.path.length === 0) return
    const m = this.state.matrix
    const scale = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) || 1
    this.ops.push({
      type: 'stroke',
      path: [...this.path],
      style,
      styleMatrix: m,
      lineWidth: this.state.lineWidth * scale,
      cap: this.state.lineCap,
      join: this.state.lineJoin,
      miterLimit: this.state.miterLimit,
      dash: this.state.dash.map((d) => d * scale),
      ...this.common(),
    })
  }

  clip(a?: unknown, b?: unknown): void {
    if (typeof a === 'object' && a !== null) return
    const rule: FillRule = (a ?? b) === 'evenodd' ? 'evenodd' : 'nonzero'
    this.state.clip = { id: ++this.clipIds, path: [...this.path], rule, parent: this.state.clip }
  }

  fillRect(x: number, y: number, w: number, h: number): void {
    const saved = { path: this.path, current: this.current, start: this.start }
    this.beginPath()
    this.rect(x, y, w, h)
    this.fill()
    this.path = saved.path
    this.current = saved.current
    this.start = saved.start
  }

  clearRect(): void {
    // Export starts from a transparent surface; there is nothing to clear.
  }

  createLinearGradient(x0: number, y0: number, x1: number, y1: number): CanvasGradient {
    return new RecordedGradient('linear', [x0, y0, x1, y1]) as unknown as CanvasGradient
  }

  createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number): CanvasGradient {
    return new RecordedGradient('radial', [x0, y0, r0, x1, y1, r1]) as unknown as CanvasGradient
  }

  createConicGradient(angle: number, x: number, y: number): CanvasGradient {
    return new RecordedGradient('conic', [angle, x, y]) as unknown as CanvasGradient
  }

  createPattern(image: CanvasImageSource, repetition: string | null): CanvasPattern | null {
    const img = image as RecordedImage
    if (!img || !img.width || !img.height) return null
    return new RecordedPattern(img, repetition !== 'no-repeat') as unknown as CanvasPattern
  }

  drawImage(image: CanvasImageSource, ...args: number[]): void {
    const img = image as RecordedImage
    const iw = img.width
    const ih = img.height
    if (!iw || !ih) return
    let dx: number, dy: number, dw: number, dh: number
    if (args.length >= 8) [, , , , dx, dy, dw, dh] = args
    else if (args.length >= 4) [dx, dy, dw, dh] = args
    else [dx, dy, dw, dh] = [args[0] ?? 0, args[1] ?? 0, iw, ih]
    const matrix = multiply(this.state.matrix, [dw / iw, 0, 0, dh / ih, dx, dy])
    this.ops.push({ type: 'image', image: img, matrix, width: iw, height: ih, ...this.common() })
  }

  measureText(text: string): TextMetrics {
    const width = this.measure(text, this.state.font)
    const size = fontSizeOf(this.state.font)
    return {
      width,
      actualBoundingBoxAscent: size * 0.8,
      actualBoundingBoxDescent: size * 0.2,
      actualBoundingBoxLeft: 0,
      actualBoundingBoxRight: width,
      fontBoundingBoxAscent: size * 0.9,
      fontBoundingBoxDescent: size * 0.25,
    } as TextMetrics
  }

  fillText(text: string, x: number, y: number): void {
    const style = this.recordStyle(this.state.fillStyle)
    if (!style || text.length === 0) return
    const spacing = parseFloat(this.state.letterSpacing) || 0
    const width = this.measure(text, this.state.font) + spacing * [...text].length
    let ox = x
    if (this.state.textAlign === 'center') ox -= width / 2
    else if (this.state.textAlign === 'right' || this.state.textAlign === 'end') ox -= width
    this.ops.push({
      type: 'text',
      text,
      matrix: multiply(this.state.matrix, [1, 0, 0, 1, ox, y]),
      font: this.state.font,
      letterSpacing: spacing,
      width,
      style,
      styleMatrix: this.state.matrix,
      ...this.common(),
    })
  }
}

/** Font size in px from a CSS font string. */
export function fontSizeOf(font: string): number {
  const m = /([\d.]+)px/.exec(font)
  return m ? parseFloat(m[1]) : 10
}

export interface ParsedFont {
  style: 'normal' | 'italic'
  weight: number
  size: number
  family: string
}

/** Splits a CSS font string (as `cssFont` writes it) into its parts. */
export function parseFont(font: string): ParsedFont {
  const m = /^\s*(italic\s+|oblique\s+)?(?:(normal|bold|\d{3})\s+)?([\d.]+)px(?:\/[^\s]+)?\s+(.+)$/.exec(font)
  if (!m) return { style: 'normal', weight: 400, size: fontSizeOf(font), family: 'sans-serif' }
  const weight = m[2] === 'bold' ? 700 : m[2] && m[2] !== 'normal' ? parseInt(m[2], 10) : 400
  return { style: m[1] ? 'italic' : 'normal', weight, size: parseFloat(m[3]), family: m[4].trim() }
}

/** The identity transform, re-exported for writers. */
export { IDENTITY }
