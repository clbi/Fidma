/**
 * Test helpers for the canvas engine: a recording 2D context that needs no
 * real canvas (jsdom has none), and small builders for documents.
 */
import { createNode, type FidmaNode, type NewNode, type NodeId, type NodeType } from '../doc/schema'
import type { CanvasTarget, Context2D } from './canvas2d'

export interface DrawCall {
  op: string
  args: unknown[]
  /** Style state at the time of a fill or stroke. */
  style?: {
    fillStyle?: unknown
    strokeStyle?: unknown
    globalAlpha: number
    lineWidth?: number
    composite?: string
    font?: string
    filter?: string
    shadowBlur?: number
    shadowColor?: string
  }
}

/** A canvas whose context records every call instead of drawing. */
export function recordingCanvas(width = 300, height = 150): CanvasTarget & { calls: DrawCall[]; ctx: Context2D } {
  const calls: DrawCall[] = []
  const stack: Array<Record<string, unknown>> = []
  const state: Record<string, unknown> = {
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    lineJoin: 'miter',
    lineCap: 'butt',
    miterLimit: 10,
    filter: 'none',
    shadowColor: 'rgba(0, 0, 0, 0)',
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    font: '10px sans-serif',
    textBaseline: 'alphabetic',
    textAlign: 'start',
    letterSpacing: '0px',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
  }
  const record = (op: string) => (...args: unknown[]) => {
    const call: DrawCall = { op, args }
    if (op === 'fill' || op === 'stroke' || op === 'fillRect' || op === 'fillText' || op === 'drawImage') {
      call.style = {
        fillStyle: state.fillStyle,
        strokeStyle: state.strokeStyle,
        globalAlpha: state.globalAlpha as number,
        lineWidth: state.lineWidth as number,
        composite: state.globalCompositeOperation as string,
        font: state.font as string,
        filter: state.filter as string,
        shadowBlur: state.shadowBlur as number,
        shadowColor: state.shadowColor as string,
      }
    }
    calls.push(call)
  }
  const methods = [
    'setTransform', 'transform', 'clearRect', 'fillRect', 'beginPath', 'closePath', 'moveTo', 'lineTo',
    'arcTo', 'arc', 'ellipse', 'rect', 'fill', 'stroke', 'clip', 'bezierCurveTo', 'setLineDash', 'drawImage',
    'fillText',
  ]
  const ctx: Record<string, unknown> = {}
  for (const m of methods) ctx[m] = record(m)
  // Gradients and patterns record their colour stops.
  const paintObject = (op: string) => (...args: unknown[]) => {
    const obj = { kind: op, args, stops: [] as unknown[], addColorStop: (o: number, c: string) => obj.stops.push([o, c]), setTransform: () => {} }
    calls.push({ op, args, style: { globalAlpha: state.globalAlpha as number } })
    return obj
  }
  for (const m of ['createLinearGradient', 'createRadialGradient', 'createConicGradient', 'createPattern']) ctx[m] = paintObject(m)
  // Track the current transform so getTransform works like a real context.
  let m = [1, 0, 0, 1, 0, 0]
  const mul = (a: number[], b: number[]) => [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5],
  ]
  const recordSet = ctx.setTransform as (...a: unknown[]) => void
  const recordTransform = ctx.transform as (...a: unknown[]) => void
  ctx.setTransform = (...args: unknown[]) => {
    const a = args[0] as { a?: number } | number
    m = typeof a === 'object' ? [a.a!, (a as DOMMatrix).b, (a as DOMMatrix).c, (a as DOMMatrix).d, (a as DOMMatrix).e, (a as DOMMatrix).f] : (args as number[])
    recordSet(...args)
  }
  ctx.transform = (...args: unknown[]) => {
    m = mul(m, args as number[])
    recordTransform(...args)
  }
  ctx.getTransform = () => ({ a: m[0], b: m[1], c: m[2], d: m[3], e: m[4], f: m[5] })
  const matrices: number[][] = []
  ctx.measureText = (text: string) => ({ width: text.length * 8, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2, fontBoundingBoxAscent: 10, fontBoundingBoxDescent: 3 })
  ctx.save = () => {
    matrices.push(m)
    stack.push({ ...state })
    calls.push({ op: 'save', args: [] })
  }
  ctx.restore = () => {
    m = matrices.pop() ?? m
    Object.assign(state, stack.pop())
    calls.push({ op: 'restore', args: [] })
  }
  for (const key of Object.keys(state)) {
    Object.defineProperty(ctx, key, { get: () => state[key], set: (v) => {
        state[key] = v
      }, enumerable: true })
  }
  const canvas = {
    width,
    height,
    calls,
    ctx: ctx as unknown as Context2D,
    getContext: () => ctx as unknown as Context2D,
  }
  return canvas
}

let counter = 0

/** A node with a readable, unique id unless one is given. */
export function node<T extends NodeType>(
  type: T,
  init: Partial<NewNode<T>> & { parentId: NodeId | null },
): FidmaNode {
  const id = init.id ?? `${type}${++counter}`
  const index = init.index ?? `a${String(counter).padStart(6, '0')}`
  return createNode(type, { ...init, id, index } as NewNode<T>)
}

/** A page plus `count` rectangles scattered on a grid, for benchmarks. */
export function gridDocument(count: number, opts: { rotate?: boolean; frames?: number } = {}): {
  nodes: FidmaNode[]
  pageId: NodeId
} {
  const pageId = 'page'
  const nodes: FidmaNode[] = [createNode('page', { id: pageId, parentId: null, index: 'a0' })]
  const frames = opts.frames ?? 0
  const frameIds: NodeId[] = []
  for (let f = 0; f < frames; f++) {
    const id = `frame${f}`
    frameIds.push(id)
    nodes.push(createNode('frame', { id, parentId: pageId, index: `a${String(f).padStart(6, '0')}`, x: f * 2000, y: -2000, width: 1800, height: 1800 }))
  }
  const cols = Math.ceil(Math.sqrt(count))
  for (let i = 0; i < count; i++) {
    const parent = frames > 0 ? frameIds[i % frames] : pageId
    const col = i % cols
    const row = Math.floor(i / cols)
    nodes.push(
      createNode(i % 2 === 0 ? 'rectangle' : 'ellipse', {
        id: `n${i}`,
        parentId: parent,
        index: `b${String(i).padStart(6, '0')}`,
        x: col * 60,
        y: row * 60,
        width: 40,
        height: 30,
        rotation: opts.rotate ? (i * 7) % 360 : 0,
      }),
    )
  }
  return { nodes, pageId }
}
