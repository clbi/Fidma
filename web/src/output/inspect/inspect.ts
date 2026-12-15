// What inspect mode lists for a selection (O-05): its colours, text styles
// and exportable assets, collected from the selected layers and everything
// inside them.
import type { FileDoc } from '../../doc/file.ts'
import type { Color, FidmaNode, NodeId, Paint, TextStyle } from '../../doc/schema.ts'
import { findStyle } from '../../doc/systems/styles.ts'
import { colorToHex } from '../../editor/properties.ts'
import { cssColorValue } from './css.ts'

/** The selected nodes and their descendants, in tree order. */
export function subtree(file: FileDoc, ids: readonly NodeId[]): FidmaNode[] {
  const out: FidmaNode[] = []
  const seen = new Set<NodeId>()
  const walk = (id: NodeId) => {
    if (seen.has(id)) return
    seen.add(id)
    const node = file.node(id)
    if (!node) return
    out.push(node)
    for (const child of file.children(id)) walk(child.id)
  }
  for (const id of ids) walk(id)
  return out
}

export interface ColorEntry {
  /** CSS value: #RRGGBB or rgba(). */
  value: string
  hex: string
  /** Name of the colour style it comes from, when there is one. */
  style?: string
  /** How many layers use it. */
  uses: number
}

function solidColors(paints: readonly Paint[]): Color[] {
  const out: Color[] = []
  for (const p of paints) {
    if (!p.visible) continue
    if (p.type === 'solid') out.push({ ...p.color, a: p.color.a * p.opacity })
    else if (p.type !== 'image') for (const s of p.stops) out.push({ ...s.color, a: s.color.a * p.opacity })
  }
  return out
}

/** The colours of fills and strokes, most used first. */
export function collectColors(file: FileDoc, nodes: readonly FidmaNode[]): ColorEntry[] {
  const map = new Map<string, ColorEntry>()
  const add = (c: Color, styleId: string | null | undefined) => {
    const value = cssColorValue(c)
    const style = styleId ? findStyle(file, styleId)?.name : undefined
    const key = `${value}|${style ?? ''}`
    const entry = map.get(key)
    if (entry) entry.uses++
    else map.set(key, { value, hex: `#${colorToHex(c)}`, style, uses: 1 })
  }
  for (const node of nodes) {
    if (node.type === 'page') continue
    if ('fills' in node) for (const c of solidColors(node.type === 'text' ? (node.style.fills ?? node.fills) : node.fills)) add(c, node.fillStyleId)
    if ('strokes' in node && node.strokeWeight > 0) for (const c of solidColors(node.strokes)) add(c, node.strokeStyleId)
    for (const e of node.effects) if (e.visible && (e.type === 'drop-shadow' || e.type === 'inner-shadow')) add(e.color, node.effectStyleId)
  }
  return [...map.values()].sort((a, b) => b.uses - a.uses || a.value.localeCompare(b.value))
}

export interface TextStyleEntry {
  style: TextStyle
  /** Name of the text style, when the text uses one. */
  name?: string
  /** A sample of the text. */
  sample: string
  uses: number
}

const styleKey = (s: TextStyle) =>
  JSON.stringify([s.fontFamily, s.fontWeight, s.italic, s.fontSize, s.lineHeight, s.letterSpacing, s.textCase, s.textDecoration])

/** The text styles of text layers, with the style's name where one is used. */
export function collectTextStyles(file: FileDoc, nodes: readonly FidmaNode[]): TextStyleEntry[] {
  const map = new Map<string, TextStyleEntry>()
  for (const node of nodes) {
    if (node.type !== 'text') continue
    const styles: TextStyle[] = [node.style, ...node.runs.map((r) => ({ ...node.style, ...r.style }))]
    for (const s of styles) {
      const name = s === node.style && node.textStyleId ? findStyle(file, node.textStyleId)?.name : undefined
      const key = styleKey(s) + (name ?? '')
      const entry = map.get(key)
      if (entry) {
        if (s === node.style) entry.uses++
        continue
      }
      map.set(key, { style: s, name, sample: node.characters.slice(0, 40), uses: s === node.style ? 1 : 0 })
    }
  }
  return [...map.values()].sort((a, b) => b.uses - a.uses)
}

/** Layers worth exporting: those with export settings, and image fills. */
export function collectAssets(nodes: readonly FidmaNode[]): FidmaNode[] {
  return nodes.filter(
    (n) => n.type !== 'page' && (n.exportSettings.length > 0 || n.type === 'image' || ('fills' in n && n.fills.some((p) => p.visible && p.type === 'image'))),
  )
}
