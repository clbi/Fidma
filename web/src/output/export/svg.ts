/**
 * SVG writer for export (O-01): turns a recorded display list into an SVG
 * document. Shapes are paths in device coordinates, text stays text (with
 * the font's family, weight and style), images are embedded as data URLs.
 *
 * Not in SVG: conic (angular) gradients, which become their middle colour.
 */
import { invert, multiply, type Matrix } from '../../canvas/math.ts'
import { parseFont, type Clip, type DisplayList, type DrawOp, type GradientStop, type PathCommand, type RecordedImage, type RecordedStyle, type Rgba } from './recorder.ts'

/** Encodes an image as a data URL (PNG). */
export type ImageToDataUrl = (image: RecordedImage) => Promise<string>

export function num(n: number): string {
  if (!Number.isFinite(n)) return '0'
  const r = Math.round(n * 1000) / 1000
  return Object.is(r, -0) ? '0' : String(r)
}

export function pathData(path: readonly PathCommand[]): string {
  const out: string[] = []
  for (const c of path) {
    if (c[0] === 'Z') out.push('Z')
    else out.push(c[0] + c.slice(1).map((v) => num(v as number)).join(' '))
  }
  return out.join('')
}

function escapeXml(s: string): string {
  return s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[ch] ?? ch)
}

function rgb(c: Rgba): string {
  const ch = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255)
  return `rgb(${ch(c.r)},${ch(c.g)},${ch(c.b)})`
}

function matrixAttr(m: Matrix): string {
  return `matrix(${m.map(num).join(' ')})`
}

function isIdentity(m: Matrix): boolean {
  return m[0] === 1 && m[1] === 0 && m[2] === 0 && m[3] === 1 && m[4] === 0 && m[5] === 0
}

/** The colour halfway along a gradient, used where a format has no such gradient. */
export function middleColor(stops: readonly GradientStop[]): Rgba {
  if (stops.length === 1) return stops[0].color
  const t = 0.5
  let a = stops[0]
  let b = stops[stops.length - 1]
  for (let i = 0; i < stops.length - 1; i++) {
    if (stops[i].offset <= t && stops[i + 1].offset >= t) {
      a = stops[i]
      b = stops[i + 1]
      break
    }
  }
  const f = b.offset > a.offset ? (t - a.offset) / (b.offset - a.offset) : 0
  const mix = (x: number, y: number) => x + (y - x) * Math.min(1, Math.max(0, f))
  return { r: mix(a.color.r, b.color.r), g: mix(a.color.g, b.color.g), b: mix(a.color.b, b.color.b), a: mix(a.color.a, b.color.a) }
}

class SvgBuilder {
  private defs: string[] = []
  private ids = 0
  private clips = new Map<Clip, string>()
  private images = new Map<RecordedImage, Promise<string>>()
  private readonly toDataUrl: ImageToDataUrl

  constructor(toDataUrl: ImageToDataUrl) {
    this.toDataUrl = toDataUrl
  }

  private id(prefix: string): string {
    return `${prefix}${++this.ids}`
  }

  defsXml(): string {
    return this.defs.length > 0 ? `<defs>${this.defs.join('')}</defs>` : ''
  }

  clipRef(clip: Clip): string {
    let id = this.clips.get(clip)
    if (id) return id
    id = this.id('clip')
    this.clips.set(clip, id)
    const parent = clip.parent ? ` clip-path="url(#${this.clipRef(clip.parent)})"` : ''
    this.defs.push(`<clipPath id="${id}"${parent}><path d="${pathData(clip.path)}" clip-rule="${clip.rule}"/></clipPath>`)
    return id
  }

  private dataUrl(image: RecordedImage): Promise<string> {
    let p = this.images.get(image)
    if (!p) {
      p = this.toDataUrl(image)
      this.images.set(image, p)
    }
    return p
  }

  private stops(stops: readonly GradientStop[]): string {
    return stops
      .map((s) => `<stop offset="${num(s.offset)}" stop-color="${rgb(s.color)}"${s.color.a < 1 ? ` stop-opacity="${num(s.color.a)}"` : ''}/>`)
      .join('')
  }

  /** Paint attribute value and opacity for a style, adding definitions as needed. */
  async paint(style: RecordedStyle, m: Matrix): Promise<{ value: string; opacity: number }> {
    const transform = isIdentity(m) ? '' : ` gradientTransform="${matrixAttr(m)}"`
    switch (style.kind) {
      case 'color':
        return { value: rgb(style.color), opacity: style.color.a }
      case 'linear': {
        const id = this.id('grad')
        const [x1, y1, x2, y2] = style.coords.map(num)
        this.defs.push(
          `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"${transform}>${this.stops(style.stops)}</linearGradient>`,
        )
        return { value: `url(#${id})`, opacity: 1 }
      }
      case 'radial': {
        const id = this.id('grad')
        const [fx, fy, fr, cx, cy, r] = style.coords.map(num)
        this.defs.push(
          `<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="${cx}" cy="${cy}" r="${r}" fx="${fx}" fy="${fy}" fr="${fr}"${transform}>${this.stops(style.stops)}</radialGradient>`,
        )
        return { value: `url(#${id})`, opacity: 1 }
      }
      case 'conic': {
        const c = middleColor(style.stops)
        return { value: rgb(c), opacity: c.a }
      }
      case 'pattern': {
        const id = this.id('pat')
        const { width, height } = style.image
        const href = await this.dataUrl(style.image)
        this.defs.push(
          `<pattern id="${id}" patternUnits="userSpaceOnUse" width="${num(width)}" height="${num(height)}"${isIdentity(m) ? '' : ` patternTransform="${matrixAttr(m)}"`}><image href="${href}" width="${num(width)}" height="${num(height)}"/></pattern>`,
        )
        return { value: `url(#${id})`, opacity: 1 }
      }
    }
  }

  async element(op: DrawOp): Promise<string> {
    const attrs: string[] = []
    if (op.alpha < 1) attrs.push(`opacity="${num(op.alpha)}"`)
    if (op.blend !== 'normal') attrs.push(`style="mix-blend-mode:${op.blend}"`)
    switch (op.type) {
      case 'fill': {
        const p = await this.paint(op.style, op.styleMatrix)
        attrs.unshift(`d="${pathData(op.path)}"`, `fill="${p.value}"`)
        if (p.opacity < 1) attrs.push(`fill-opacity="${num(p.opacity)}"`)
        if (op.rule === 'evenodd') attrs.push('fill-rule="evenodd"')
        return `<path ${attrs.join(' ')}/>`
      }
      case 'stroke': {
        const p = await this.paint(op.style, op.styleMatrix)
        attrs.unshift(`d="${pathData(op.path)}"`, 'fill="none"', `stroke="${p.value}"`, `stroke-width="${num(op.lineWidth)}"`)
        if (p.opacity < 1) attrs.push(`stroke-opacity="${num(p.opacity)}"`)
        if (op.cap !== 'butt') attrs.push(`stroke-linecap="${op.cap}"`)
        if (op.join !== 'miter') attrs.push(`stroke-linejoin="${op.join}"`)
        else if (op.miterLimit !== 4) attrs.push(`stroke-miterlimit="${num(op.miterLimit)}"`)
        if (op.dash.length > 0) attrs.push(`stroke-dasharray="${op.dash.map(num).join(' ')}"`)
        return `<path ${attrs.join(' ')}/>`
      }
      case 'image': {
        const href = await this.dataUrl(op.image)
        attrs.unshift(`href="${href}"`, `width="${num(op.width)}"`, `height="${num(op.height)}"`, `transform="${matrixAttr(op.matrix)}"`)
        return `<image ${attrs.join(' ')} preserveAspectRatio="none"/>`
      }
      case 'text': {
        const font = parseFont(op.font)
        // Gradients are defined in the space the text was drawn in, which is the text's own space shifted.
        const p = await this.paint(op.style, textStyleMatrix(op.styleMatrix, op.matrix))
        attrs.unshift(
          `transform="${matrixAttr(op.matrix)}"`,
          `font-family="${escapeXml(font.family)}"`,
          `font-size="${num(font.size)}"`,
          `fill="${p.value}"`,
        )
        if (font.weight !== 400) attrs.push(`font-weight="${font.weight}"`)
        if (font.style === 'italic') attrs.push('font-style="italic"')
        if (op.letterSpacing !== 0) attrs.push(`letter-spacing="${num(op.letterSpacing)}"`)
        if (p.opacity < 1) attrs.push(`fill-opacity="${num(p.opacity)}"`)
        return `<text ${attrs.join(' ')} xml:space="preserve">${escapeXml(op.text)}</text>`
      }
    }
  }
}

/**
 * Gradients for text are set up in the coordinates the text was drawn in;
 * the text element has its own transform, so express the gradient relative
 * to it.
 */
function textStyleMatrix(style: Matrix, text: Matrix): Matrix {
  const inv = invert(text)
  return inv ? multiply(inv, style) : style
}

function sameClip(a: Clip | null, b: Clip | null): boolean {
  return a === b
}

/** Writes an SVG document for a display list. */
export async function writeSvg(list: DisplayList, toDataUrl: ImageToDataUrl): Promise<string> {
  const b = new SvgBuilder(toDataUrl)
  const body: string[] = []
  let i = 0
  const { ops } = list
  while (i < ops.length) {
    const clip = ops[i].clip
    const group: string[] = []
    while (i < ops.length && sameClip(ops[i].clip, clip)) group.push(await b.element(ops[i++]))
    body.push(clip ? `<g clip-path="url(#${b.clipRef(clip)})">${group.join('')}</g>` : group.join(''))
  }
  const w = num(list.width)
  const h = num(list.height)
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" fill="none">` +
    b.defsXml() +
    body.join('') +
    '</svg>\n'
  )
}
