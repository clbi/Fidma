// CSS for a node in inspect mode (O-05). The node is read from the file, so
// styles, variables and instance overrides are already applied. Lines are
// `property: value;` without the selector, ready to paste.
import type { FileDoc } from '../../doc/file.ts'
import type { Color, Effect, FidmaNode, LineHeight, Paint, TextStyle } from '../../doc/schema.ts'
import { colorToHex } from '../../editor/properties.ts'

const num = (n: number) => String(Math.round(n * 100) / 100)
const px = (n: number) => (n === 0 ? '0' : `${num(n)}px`)

/** #RRGGBB, or rgba() when the colour is not opaque. */
export function cssColorValue(c: Color, opacity = 1): string {
  const a = Math.round(c.a * opacity * 100) / 100
  if (a >= 1) return `#${colorToHex(c)}`
  const ch = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255)
  return `rgba(${ch(c.r)}, ${ch(c.g)}, ${ch(c.b)}, ${a})`
}

/** One CSS background layer for a paint, or null for an image or a hidden paint. */
export function paintCSS(p: Paint): string | null {
  if (!p.visible) return null
  if (p.type === 'solid') return cssColorValue(p.color, p.opacity)
  if (p.type === 'image') return null
  const stops = p.stops.map((s) => `${cssColorValue(s.color, p.opacity)} ${num(s.position * 100)}%`).join(', ')
  if (p.type === 'linear-gradient') {
    // The gradient transform maps (0,0.5)→(1,0.5) in its unit box; its
    // direction gives the CSS angle (0deg points up, clockwise).
    const [a, b] = [p.transform[0], p.transform[1]]
    const angle = Math.round(((Math.atan2(b, a) * 180) / Math.PI + 90 + 360) % 360)
    return `linear-gradient(${angle}deg, ${stops})`
  }
  if (p.type === 'radial-gradient') return `radial-gradient(${stops})`
  return `conic-gradient(${stops})`
}

function shadowCSS(e: Effect): string | null {
  if (!e.visible || (e.type !== 'drop-shadow' && e.type !== 'inner-shadow')) return null
  const inset = e.type === 'inner-shadow' ? 'inset ' : ''
  return `${inset}${px(e.offset.x)} ${px(e.offset.y)} ${px(e.radius)} ${px(e.spread)} ${cssColorValue(e.color)}`
}

export function lineHeightCSS(lh: LineHeight): string {
  if (lh.unit === 'auto') return 'normal'
  return lh.unit === 'px' ? px(lh.value) : `${num(lh.value)}%`
}

/** CSS for a text style, as `property: value;` lines. */
export function textStyleCSS(s: Partial<TextStyle>): string[] {
  const out: string[] = []
  if (s.fontFamily) out.push(`font-family: "${s.fontFamily}";`)
  if (s.fontSize !== undefined) out.push(`font-size: ${px(s.fontSize)};`)
  if (s.fontWeight !== undefined) out.push(`font-weight: ${s.fontWeight};`)
  if (s.italic) out.push('font-style: italic;')
  if (s.lineHeight) out.push(`line-height: ${lineHeightCSS(s.lineHeight)};`)
  if (s.letterSpacing && s.letterSpacing.value !== 0) {
    const v = s.letterSpacing.unit === 'px' ? px(s.letterSpacing.value) : `${num(s.letterSpacing.value / 100)}em`
    out.push(`letter-spacing: ${v};`)
  }
  if (s.textCase && s.textCase !== 'original') {
    out.push(`text-transform: ${s.textCase === 'upper' ? 'uppercase' : s.textCase === 'lower' ? 'lowercase' : 'capitalize'};`)
  }
  if (s.textDecoration && s.textDecoration !== 'none') {
    out.push(`text-decoration: ${s.textDecoration === 'strikethrough' ? 'line-through' : 'underline'};`)
  }
  return out
}

const ALIGN: Record<string, string> = { min: 'flex-start', center: 'center', max: 'flex-end', 'space-between': 'space-between' }

/** CSS for a node, as `property: value;` lines. */
export function nodeCSS(file: FileDoc, node: FidmaNode): string[] {
  if (node.type === 'page') return []
  const out: string[] = []
  const parent = node.parentId ? file.node(node.parentId) : null
  out.push(`width: ${px(node.width)};`, `height: ${px(node.height)};`)
  const absolute = parent && parent.type !== 'page' && (!('layoutMode' in parent) || parent.layoutMode === 'none' || node.layoutPositioning === 'absolute')
  if (absolute) out.push('position: absolute;', `left: ${px(node.x)};`, `top: ${px(node.y)};`)
  if (node.rotation) out.push(`transform: rotate(${num(node.rotation)}deg);`)

  if ('layoutMode' in node && node.layoutMode !== 'none') {
    out.push('display: flex;', `flex-direction: ${node.layoutMode === 'horizontal' ? 'row' : 'column'};`)
    if (node.layoutWrap) out.push('flex-wrap: wrap;')
    out.push(`justify-content: ${ALIGN[node.primaryAxisAlignItems]};`, `align-items: ${ALIGN[node.counterAxisAlignItems]};`)
    if (node.itemSpacing && node.primaryAxisAlignItems !== 'space-between') out.push(`gap: ${px(node.itemSpacing)};`)
    const pad = [node.paddingTop, node.paddingRight, node.paddingBottom, node.paddingLeft]
    if (pad.some((p) => p !== 0)) out.push(`padding: ${pad.map(px).join(' ')};`)
  }
  if ('clipsContent' in node && node.clipsContent) out.push('overflow: hidden;')

  if (node.type === 'text') {
    const fills = (node.style.fills ?? node.fills).map(paintCSS).filter((v): v is string => v !== null)
    if (fills.length) out.push(`color: ${fills[fills.length - 1]};`)
    out.push(...textStyleCSS(node.style))
    if (node.textAlign !== 'left') out.push(`text-align: ${node.textAlign};`)
  } else if ('fills' in node) {
    const layers = node.fills.map(paintCSS).filter((v): v is string => v !== null).reverse()
    if (layers.length === 1 && !layers[0].includes('gradient')) out.push(`background: ${layers[0]};`)
    else if (layers.length) out.push(`background: ${layers.join(', ')};`)
  }
  if ('strokes' in node && node.type !== 'text' && node.strokeWeight > 0) {
    const stroke = node.strokes.find((p) => p.visible && p.type === 'solid')
    if (stroke && stroke.type === 'solid') {
      const style = node.strokeDashes.length ? 'dashed' : 'solid'
      out.push(`border: ${px(node.strokeWeight)} ${style} ${cssColorValue(stroke.color, stroke.opacity)};`)
      if (node.strokeAlign !== 'center' && node.strokeAlign !== 'inside') out.push('box-sizing: content-box;')
      else out.push('box-sizing: border-box;')
    }
  }
  if ('cornerRadius' in node) {
    const r = node.cornerRadius
    if (typeof r === 'number') {
      if (r > 0) out.push(`border-radius: ${px(r)};`)
    } else if (r.some((v) => v > 0)) {
      out.push(`border-radius: ${r.map(px).join(' ')};`)
    }
  }
  if (node.type === 'ellipse') out.push('border-radius: 50%;')
  if (node.opacity < 1) out.push(`opacity: ${num(node.opacity)};`)
  if (node.blendMode !== 'normal') out.push(`mix-blend-mode: ${node.blendMode};`)
  const shadows = node.effects.map(shadowCSS).filter((v): v is string => v !== null)
  if (shadows.length) out.push(`box-shadow: ${shadows.join(', ')};`)
  const blur = node.effects.find((e) => e.visible && e.type === 'layer-blur')
  if (blur) out.push(`filter: blur(${px(blur.radius / 2)});`)
  const backdrop = node.effects.find((e) => e.visible && e.type === 'background-blur')
  if (backdrop) out.push(`backdrop-filter: blur(${px(backdrop.radius / 2)});`)
  return out
}
