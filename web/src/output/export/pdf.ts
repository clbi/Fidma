/**
 * PDF writer for export (O-01): turns a recorded display list into a one
 * page PDF, 1 px to 1 pt. Shapes, strokes, clips and linear and radial
 * gradients stay vector; images are embedded losslessly (Flate, with an
 * alpha mask).
 *
 * Text is drawn as a high resolution image of the glyphs, so it looks the
 * same as on the canvas whatever the font, with an invisible text layer on
 * top so the PDF can still be searched and copied. Conic gradients become
 * their middle colour, and gradient stop alpha is averaged.
 */
import { multiply, type Matrix } from '../../canvas/math.ts'
import type { Clip, DisplayList, DrawOp, GradientStop, PathCommand, RecordedImage, RecordedStyle, Rgba, TextOp } from './recorder.ts'
import { middleColor } from './svg.ts'

export interface Pixels {
  width: number
  height: number
  /** Row-major RGBA, 4 bytes per pixel, not premultiplied. */
  rgba: Uint8ClampedArray | Uint8Array
}

/** A raster of a text op and where it goes in the text's own space. */
export interface TextRaster {
  pixels: Pixels
  x: number
  y: number
  width: number
  height: number
}

export interface PdfHelpers {
  pixels(image: RecordedImage): Promise<Pixels>
  rasterizeText(op: TextOp): Promise<TextRaster | null>
  /** zlib compression; without it streams are stored uncompressed. */
  deflate?: (data: Uint8Array) => Promise<Uint8Array>
}

const enc = new TextEncoder()

export function pdfNum(n: number): string {
  if (!Number.isFinite(n)) return '0'
  const clamped = Math.max(-1e6, Math.min(1e6, n))
  const r = Math.round(clamped * 1000) / 1000
  return Object.is(r, -0) ? '0' : String(r)
}

function nums(values: readonly number[]): string {
  return values.map(pdfNum).join(' ')
}

/** A PDF literal string in WinAnsi; characters outside it become '?'. */
export function pdfString(text: string): string {
  let out = '('
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 63
    const byte = code < 0x7f || (code >= 0xa0 && code <= 0xff) ? code : 63
    if (byte === 0x28 || byte === 0x29 || byte === 0x5c) out += '\\' + String.fromCharCode(byte)
    else if (byte < 0x20 || byte > 0x7e) out += '\\' + byte.toString(8).padStart(3, '0')
    else out += String.fromCharCode(byte)
  }
  return out + ')'
}

const BLEND: Record<string, string> = {
  multiply: 'Multiply',
  screen: 'Screen',
  overlay: 'Overlay',
  darken: 'Darken',
  lighten: 'Lighten',
  'color-dodge': 'ColorDodge',
  'color-burn': 'ColorBurn',
  'hard-light': 'HardLight',
  'soft-light': 'SoftLight',
  difference: 'Difference',
  exclusion: 'Exclusion',
  hue: 'Hue',
  saturation: 'Saturation',
  color: 'Color',
  luminosity: 'Luminosity',
}

const CAP: Record<CanvasLineCap, number> = { butt: 0, round: 1, square: 2 }
const JOIN: Record<CanvasLineJoin, number> = { miter: 0, round: 1, bevel: 2 }

function pathOps(path: readonly PathCommand[]): string {
  const out: string[] = []
  for (const c of path) {
    switch (c[0]) {
      case 'M':
        out.push(`${nums([c[1], c[2]])} m`)
        break
      case 'L':
        out.push(`${nums([c[1], c[2]])} l`)
        break
      case 'C':
        out.push(`${nums(c.slice(1) as number[])} c`)
        break
      case 'Z':
        out.push('h')
        break
    }
  }
  return out.join('\n')
}

interface PdfObject {
  dict: string
  stream?: Uint8Array
}

class PdfBuilder {
  readonly objects: (PdfObject | null)[] = []
  readonly gstates = new Map<string, string>()
  readonly patterns = new Map<string, number>()
  readonly xobjects = new Map<string, number>()
  private imageRefs = new Map<RecordedImage, Promise<number>>()
  private names = 0
  readonly helpers: PdfHelpers
  /** Default page space from device space (y flipped). */
  readonly flip: Matrix

  constructor(helpers: PdfHelpers, height: number) {
    this.helpers = helpers
    this.flip = [1, 0, 0, -1, 0, height]
  }

  /** Reserves an object number. */
  reserve(): number {
    this.objects.push(null)
    return this.objects.length
  }

  set(ref: number, obj: PdfObject): void {
    this.objects[ref - 1] = obj
  }

  add(obj: PdfObject): number {
    const ref = this.reserve()
    this.set(ref, obj)
    return ref
  }

  async stream(dict: string, data: Uint8Array, compress = true): Promise<PdfObject> {
    if (compress && this.helpers.deflate) {
      const z = await this.helpers.deflate(data)
      return { dict: `${dict} /Filter /FlateDecode /Length ${z.length}`, stream: z }
    }
    return { dict: `${dict} /Length ${data.length}`, stream: data }
  }

  gstate(fillAlpha: number, strokeAlpha: number, blend: string): string | null {
    const bm = BLEND[blend]
    if (fillAlpha >= 1 && strokeAlpha >= 1 && !bm) return null
    const key = `${pdfNum(fillAlpha)}|${pdfNum(strokeAlpha)}|${bm ?? ''}`
    let name = this.gstates.get(key)
    if (!name) {
      name = `GS${this.gstates.size + 1}`
      this.gstates.set(key, name)
      const parts = [`/ca ${pdfNum(fillAlpha)}`, `/CA ${pdfNum(strokeAlpha)}`]
      if (bm) parts.push(`/BM /${bm}`)
      this.gstates.set(`${key}#dict`, `<< /Type /ExtGState ${parts.join(' ')} >>`)
    }
    return name
  }

  private async imageObject(pixels: Pixels): Promise<number> {
    const n = pixels.width * pixels.height
    const rgb = new Uint8Array(n * 3)
    const alpha = new Uint8Array(n)
    let opaque = true
    for (let i = 0; i < n; i++) {
      rgb[i * 3] = pixels.rgba[i * 4]
      rgb[i * 3 + 1] = pixels.rgba[i * 4 + 1]
      rgb[i * 3 + 2] = pixels.rgba[i * 4 + 2]
      alpha[i] = pixels.rgba[i * 4 + 3]
      if (alpha[i] !== 255) opaque = false
    }
    const size = `/Width ${pixels.width} /Height ${pixels.height} /BitsPerComponent 8`
    let smask = ''
    if (!opaque) {
      const ref = this.add(await this.stream(`<< /Type /XObject /Subtype /Image ${size} /ColorSpace /DeviceGray`, alpha))
      smask = ` /SMask ${ref} 0 R`
    }
    return this.add(await this.stream(`<< /Type /XObject /Subtype /Image ${size} /ColorSpace /DeviceRGB${smask}`, rgb))
  }

  image(image: RecordedImage): Promise<number> {
    let p = this.imageRefs.get(image)
    if (!p) {
      p = this.helpers.pixels(image).then((px) => this.imageObject(px))
      this.imageRefs.set(image, p)
    }
    return p
  }

  async xobject(ref: number): Promise<string> {
    const name = `Im${++this.names}`
    this.xobjects.set(name, ref)
    return name
  }

  private colorFunction(stops: readonly GradientStop[]): string {
    const c = (s: Rgba) => `[${nums([s.r, s.g, s.b])}]`
    const list = [...stops]
    if (list[0].offset > 0) list.unshift({ ...list[0], offset: 0 })
    if (list[list.length - 1].offset < 1) list.push({ ...list[list.length - 1], offset: 1 })
    if (list.length === 1) list.push({ ...list[0], offset: 1 })
    const parts: string[] = []
    const bounds: number[] = []
    let last = 0
    for (let i = 0; i < list.length - 1; i++) {
      parts.push(`<< /FunctionType 2 /Domain [0 1] /C0 ${c(list[i].color)} /C1 ${c(list[i + 1].color)} /N 1 >>`)
      if (i > 0) {
        last = Math.min(1, Math.max(list[i].offset, last + 1e-5))
        bounds.push(last)
      }
    }
    if (parts.length === 1) return parts[0]
    const encode = parts.map(() => '0 1').join(' ')
    return `<< /FunctionType 3 /Domain [0 1] /Functions [${parts.join(' ')}] /Bounds [${nums(bounds)}] /Encode [${encode}] >>`
  }

  /** A pattern name for a gradient or image style, or null for plain colours. */
  async pattern(style: RecordedStyle, m: Matrix): Promise<string | null> {
    const matrix = `/Matrix [${nums(multiply(this.flip, m))}]`
    let ref: number
    if (style.kind === 'linear' || style.kind === 'radial') {
      const type = style.kind === 'linear' ? 2 : 3
      const shading = `<< /ShadingType ${type} /ColorSpace /DeviceRGB /Coords [${nums(style.coords)}] /Function ${this.colorFunction(style.stops)} /Extend [true true] >>`
      ref = this.add({ dict: `<< /Type /Pattern /PatternType 2 /Shading ${shading} ${matrix} >>` })
    } else if (style.kind === 'pattern') {
      const img = await this.image(style.image)
      const { width: w, height: h } = style.image
      const content = enc.encode(`q ${nums([w, 0, 0, -h, 0, h])} cm /Im0 Do Q`)
      ref = this.add(
        await this.stream(
          `<< /Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 ${nums([w, h])}] /XStep ${pdfNum(w)} /YStep ${pdfNum(h)} ${matrix} /Resources << /XObject << /Im0 ${img} 0 R >> >>`,
          content,
          false,
        ),
      )
    } else return null
    const name = `P${this.patterns.size + 1}`
    this.patterns.set(name, ref)
    return name
  }
}

/** The opaque colour and alpha factor to paint a style with when it is not a pattern. */
function flatColor(style: RecordedStyle): Rgba {
  switch (style.kind) {
    case 'color':
      return style.color
    case 'conic':
      return middleColor(style.stops)
    case 'linear':
    case 'radial': {
      const a = style.stops.reduce((sum, s) => sum + s.color.a, 0) / style.stops.length
      return { r: 0, g: 0, b: 0, a }
    }
    case 'pattern':
      return { r: 0, g: 0, b: 0, a: 1 }
  }
}

function clipChain(clip: Clip | null): Clip[] {
  const out: Clip[] = []
  for (let c = clip; c; c = c.parent) out.unshift(c)
  return out
}

async function opContent(b: PdfBuilder, op: DrawOp): Promise<string> {
  const out: string[] = ['q']
  for (const c of clipChain(op.clip)) out.push(pathOps(c.path), c.rule === 'evenodd' ? 'W* n' : 'W n')

  const paintFor = async (style: RecordedStyle, m: Matrix, stroke: boolean): Promise<number> => {
    const pattern = await b.pattern(style, m)
    const color = flatColor(style)
    if (pattern) out.push(stroke ? `/Pattern CS /${pattern} SCN` : `/Pattern cs /${pattern} scn`)
    else out.push(`${nums([color.r, color.g, color.b])} ${stroke ? 'RG' : 'rg'}`)
    return color.a
  }

  switch (op.type) {
    case 'fill': {
      const a = await paintFor(op.style, op.styleMatrix, false)
      const gs = b.gstate(op.alpha * a, 1, op.blend)
      if (gs) out.push(`/${gs} gs`)
      out.push(pathOps(op.path), op.rule === 'evenodd' ? 'f*' : 'f')
      break
    }
    case 'stroke': {
      const a = await paintFor(op.style, op.styleMatrix, true)
      const gs = b.gstate(1, op.alpha * a, op.blend)
      if (gs) out.push(`/${gs} gs`)
      out.push(`${pdfNum(op.lineWidth)} w ${CAP[op.cap] ?? 0} J ${JOIN[op.join] ?? 0} j ${pdfNum(op.miterLimit)} M`)
      if (op.dash.length > 0) out.push(`[${nums(op.dash)}] 0 d`)
      out.push(pathOps(op.path), 'S')
      break
    }
    case 'image': {
      const name = await b.xobject(await b.image(op.image))
      const gs = b.gstate(op.alpha, op.alpha, op.blend)
      if (gs) out.push(`/${gs} gs`)
      out.push(`${nums(op.matrix)} cm`, `${nums([op.width, 0, 0, -op.height, 0, op.height])} cm`, `/${name} Do`)
      break
    }
    case 'text':
      out.push(await textContent(b, op))
      break
  }
  out.push('Q')
  return out.join('\n')
}

async function textContent(b: PdfBuilder, op: TextOp): Promise<string> {
  const out: string[] = []
  const raster = await b.helpers.rasterizeText(op)
  if (raster && raster.pixels.width > 0 && raster.pixels.height > 0) {
    const ref = await b.image({ width: raster.pixels.width, height: raster.pixels.height, __pixels: raster.pixels } as unknown as RecordedImage)
    const name = await b.xobject(ref)
    const gs = b.gstate(op.alpha, op.alpha, op.blend)
    out.push('q')
    if (gs) out.push(`/${gs} gs`)
    const place = multiply(op.matrix, [raster.width, 0, 0, raster.height, raster.x, raster.y])
    out.push(`${nums(place)} cm`, `1 0 0 -1 0 1 cm`, `/${name} Do`, 'Q')
  }
  // Invisible text for search and copy, stretched to the drawn width.
  const size = Math.max(1, parseFloat(/([\d.]+)px/.exec(op.font)?.[1] ?? '10'))
  const approx = [...op.text].length * size * 0.5
  const tz = approx > 0 ? (op.width / approx) * 100 : 100
  out.push(`BT 3 Tr /F1 ${pdfNum(size)} Tf ${pdfNum(tz)} Tz ${nums(multiply(op.matrix, [1, 0, 0, -1, 0, 0]))} Tm ${pdfString(op.text)} Tj ET`)
  return out.join('\n')
}

function concat(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((n, c) => n + c.length, 0)
  const out = new Uint8Array(total)
  let at = 0
  for (const c of chunks) {
    out.set(c, at)
    at += c.length
  }
  return out
}

/** Writes a one page PDF for a display list. */
export async function writePdf(list: DisplayList, helpers: PdfHelpers): Promise<Uint8Array> {
  // Text rasters reach `image()` as wrapped pixels; let the pixel helper pass them through.
  const wrapped: PdfHelpers = {
    ...helpers,
    pixels: (image) => {
      const px = (image as unknown as { __pixels?: Pixels }).__pixels
      return px ? Promise.resolve(px) : helpers.pixels(image)
    },
  }
  const b = new PdfBuilder(wrapped, list.height)
  const catalog = b.reserve()
  const pages = b.reserve()
  const page = b.reserve()
  const font = b.add({ dict: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>' })

  const body: string[] = [`1 0 0 -1 0 ${pdfNum(list.height)} cm`]
  for (const op of list.ops) body.push(await opContent(b, op))
  const content = b.add(await b.stream('<<', enc.encode(body.join('\n'))))

  const dictOf = (entries: Iterable<[string, string]>) => [...entries].map(([k, v]) => `/${k} ${v}`).join(' ')
  const gs = [...b.gstates].filter(([k]) => !k.endsWith('#dict')).map(([k, name]) => [name, b.gstates.get(`${k}#dict`) ?? ''] as [string, string])
  const resources = [
    `/Font << /F1 ${font} 0 R >>`,
    gs.length > 0 ? `/ExtGState << ${dictOf(gs)} >>` : '',
    b.patterns.size > 0 ? `/Pattern << ${dictOf([...b.patterns].map(([n, r]) => [n, `${r} 0 R`]))} >>` : '',
    b.xobjects.size > 0 ? `/XObject << ${dictOf([...b.xobjects].map(([n, r]) => [n, `${r} 0 R`]))} >>` : '',
  ]
    .filter(Boolean)
    .join(' ')

  b.set(catalog, { dict: `<< /Type /Catalog /Pages ${pages} 0 R >>` })
  b.set(pages, { dict: `<< /Type /Pages /Kids [${page} 0 R] /Count 1 >>` })
  b.set(page, {
    dict: `<< /Type /Page /Parent ${pages} 0 R /MediaBox [0 0 ${nums([list.width, list.height])}] /Resources << ${resources} >> /Contents ${content} 0 R >>`,
  })

  const chunks: Uint8Array[] = [concat([enc.encode('%PDF-1.7\n%'), new Uint8Array([0xe2, 0xe3, 0xcf, 0xd3]), enc.encode('\n')])]
  let offset = chunks[0].length
  const offsets: number[] = []
  b.objects.forEach((obj, i) => {
    offsets.push(offset)
    const o = obj ?? { dict: 'null' }
    const parts: Uint8Array[] = [enc.encode(`${i + 1} 0 obj\n${o.stream ? o.dict + ' >>' : o.dict}\n`)]
    if (o.stream) parts.push(enc.encode('stream\n'), o.stream, enc.encode('\nendstream\n'))
    parts.push(enc.encode('endobj\n'))
    for (const p of parts) {
      chunks.push(p)
      offset += p.length
    }
  })
  const xref = [`xref\n0 ${b.objects.length + 1}\n`, '0000000000 65535 f \n', ...offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`)].join('')
  chunks.push(enc.encode(`${xref}trailer\n<< /Size ${b.objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${offset}\n%%EOF\n`))
  return concat(chunks)
}
