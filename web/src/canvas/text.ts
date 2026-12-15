/**
 * Text layout (C-05): from a text node to positioned lines and pieces, with
 * the browser's font metrics. Pure apart from the measurer, so it runs in
 * tests with a fake one and in the renderer, the text tool (E-05) and export
 * with a canvas.
 *
 * Model: the characters are split into paragraphs at '\n'; each paragraph
 * into pieces (a word or a run of spaces in one style); pieces fill lines up
 * to the box width (unless the box grows in width). Indexes are UTF-16 code
 * units into `characters`, as in the schema's `TextRun`.
 */
import type {
  LetterSpacing,
  LineHeight,
  ListType,
  Paint,
  TextAlign,
  TextAutoResize,
  TextCase,
  TextDecoration,
  TextRun,
  TextStyle,
  TextVerticalAlign,
  ParagraphStyle,
} from '../doc/schema'
import type { Rect } from './math'

/** What layout needs from a text node. */
export interface TextSource {
  characters: string
  style: TextStyle
  runs: readonly TextRun[]
  paragraphs: readonly ParagraphStyle[]
  textAlign: TextAlign
  textVerticalAlign: TextVerticalAlign
  autoResize: TextAutoResize
  width: number
  height: number
  /** Node fills, used where a style has none. */
  fills: readonly Paint[]
}

export interface FontMetrics {
  ascent: number
  descent: number
}

/** Measures text in a CSS font string. Widths exclude letter spacing. */
export interface TextMeasurer {
  width(text: string, font: string): number
  metrics(font: string): FontMetrics
}

/** The resolved style of a piece. */
export interface PieceStyle {
  font: string
  fontSize: number
  /** Extra space after each character, in px. */
  letterSpacing: number
  decoration: TextDecoration
  fills: readonly Paint[]
}

export interface TextPiece {
  /** Text as drawn (after text case). */
  text: string
  /** Range in `characters`. */
  start: number
  end: number
  /** Left edge in node coordinates. */
  x: number
  width: number
  isSpace: boolean
  style: PieceStyle
}

export interface TextLine {
  start: number
  end: number
  /** Top of the line box, in node coordinates. */
  y: number
  height: number
  baseline: number
  /** Left edge of the first piece and width of the text (without trailing spaces). */
  x: number
  width: number
  pieces: TextPiece[]
  /** List marker drawn before the line ("•", "1."), on the first line of a list item. */
  marker?: { text: string; x: number; style: PieceStyle }
  /** True for the last line of a paragraph. */
  paragraphEnd: boolean
}

export interface TextLayout {
  lines: TextLine[]
  /** Size of the box after auto resize. */
  width: number
  height: number
  /** Width of the widest line. */
  contentWidth: number
  contentHeight: number
}

// ---------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------

export function cssFont(style: Pick<TextStyle, 'fontFamily' | 'fontWeight' | 'italic' | 'fontSize'>): string {
  const family = /^[\w-]+$/.test(style.fontFamily) ? style.fontFamily : JSON.stringify(style.fontFamily)
  return `${style.italic ? 'italic ' : ''}${style.fontWeight} ${style.fontSize}px ${family}, sans-serif`
}

export function letterSpacingPx(ls: LetterSpacing, fontSize: number): number {
  return ls.unit === 'px' ? ls.value : (ls.value / 100) * fontSize
}

/** Line height in px; auto uses the font's own ascent + descent, at least 1.2 × size. */
export function lineHeightPx(lh: LineHeight, fontSize: number, metrics: FontMetrics): number {
  if (lh.unit === 'px') return lh.value
  if (lh.unit === 'percent') return (lh.value / 100) * fontSize
  return Math.max(metrics.ascent + metrics.descent, fontSize * 1.2)
}

export function applyTextCase(text: string, textCase: TextCase, atWordStart: boolean): string {
  switch (textCase) {
    case 'upper':
      return text.toUpperCase()
    case 'lower':
      return text.toLowerCase()
    case 'title':
      return text.replace(/(^|\s)(\S)/g, (m, sp: string, ch: string, offset: number) =>
        offset === 0 && !atWordStart ? m : sp + ch.toUpperCase(),
      )
    default:
      return text
  }
}

/** The style at every character: the node style with the runs that cover it applied in order. */
export function styleRanges(source: Pick<TextSource, 'characters' | 'style' | 'runs'>): Array<{ start: number; end: number; style: TextStyle }> {
  const n = source.characters.length
  const cuts = new Set([0, n])
  for (const run of source.runs) {
    cuts.add(Math.max(0, Math.min(n, run.start)))
    cuts.add(Math.max(0, Math.min(n, run.end)))
  }
  const points = [...cuts].sort((a, b) => a - b)
  const out: Array<{ start: number; end: number; style: TextStyle }> = []
  for (let i = 0; i < points.length - 1; i++) {
    const start = points[i]
    const end = points[i + 1]
    if (end <= start) continue
    let style = source.style
    for (const run of source.runs) if (run.start <= start && run.end >= end) style = { ...style, ...run.style }
    const prev = out.at(-1)
    if (prev && JSON.stringify(prev.style) === JSON.stringify(style)) prev.end = end
    else out.push({ start, end, style })
  }
  return out
}

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

interface Token {
  text: string
  start: number
  end: number
  width: number
  isSpace: boolean
  style: PieceStyle
  ascent: number
  descent: number
  lineHeight: number
}

function paragraphStyleAt(paragraphs: readonly ParagraphStyle[], index: number): ParagraphStyle | undefined {
  return paragraphs.find((p) => p.start <= index && index < Math.max(p.end, p.start + 1))
}

function markerText(type: ListType, number: number): string {
  return type === 'bullet' ? '•' : type === 'number' ? `${number}.` : ''
}

/** Indent per list level, in multiples of the font size. */
const LIST_INDENT_EM = 1.5

export function layoutText(source: TextSource, measurer: TextMeasurer): TextLayout {
  const text = source.characters
  const wrap = source.autoResize !== 'width'
  const ranges = styleRanges(source)
  const metricsCache = new Map<string, FontMetrics>()
  const metricsOf = (font: string) => {
    let m = metricsCache.get(font)
    if (!m) metricsCache.set(font, (m = measurer.metrics(font)))
    return m
  }
  const pieceStyle = (s: TextStyle): PieceStyle => ({
    font: cssFont(s),
    fontSize: s.fontSize,
    letterSpacing: letterSpacingPx(s.letterSpacing, s.fontSize),
    decoration: s.textDecoration,
    fills: s.fills ?? source.fills,
  })
  const measure = (t: string, ps: PieceStyle) => measurer.width(t, ps.font) + ps.letterSpacing * [...t].length

  // Tokens per paragraph: words and space runs, split at style changes.
  const paragraphs: Array<{ start: number; end: number; tokens: Token[] }> = []
  let pStart = 0
  for (let i = 0; i <= text.length; i++) {
    if (i < text.length && text[i] !== '\n') continue
    paragraphs.push({ start: pStart, end: i, tokens: [] })
    pStart = i + 1
  }
  for (const para of paragraphs) {
    for (const range of ranges) {
      const from = Math.max(range.start, para.start)
      const to = Math.min(range.end, para.end)
      if (to <= from) continue
      const ps = pieceStyle(range.style)
      const m = metricsOf(ps.font)
      const lh = lineHeightPx(range.style.lineHeight, range.style.fontSize, m)
      const re = /\s+|\S+/g
      const slice = text.slice(from, to)
      for (let match = re.exec(slice); match; match = re.exec(slice)) {
        const start = from + match.index
        const raw = match[0]
        const atWordStart = start === 0 || /\s/.test(text[start - 1])
        const shown = applyTextCase(raw, range.style.textCase, atWordStart)
        para.tokens.push({
          text: shown,
          start,
          end: start + raw.length,
          width: measure(shown, ps),
          isSpace: /^\s+$/.test(raw),
          style: ps,
          ascent: m.ascent,
          descent: m.descent,
          lineHeight: lh,
        })
      }
    }
  }

  const baseMetrics = metricsOf(cssFont(source.style))
  const baseLineHeight = lineHeightPx(source.style.lineHeight, source.style.fontSize, baseMetrics)
  const lines: TextLine[] = []
  let y = 0
  const listCounters = new Map<number, number>()

  for (const para of paragraphs) {
    const pStyle = paragraphStyleAt(source.paragraphs, para.start)
    const listType = pStyle?.listType ?? 'none'
    const level = pStyle?.indent ?? 0
    const indent = listType === 'none' ? level * source.style.fontSize * LIST_INDENT_EM : (level + 1) * source.style.fontSize * LIST_INDENT_EM
    let marker: string | undefined
    if (listType === 'none') listCounters.clear()
    else {
      const count = (listType === 'number' ? (listCounters.get(level) ?? 0) : 0) + 1
      listCounters.set(level, count)
      for (const key of [...listCounters.keys()]) if (key > level) listCounters.delete(key)
      marker = markerText(listType, count)
    }
    const maxWidth = wrap ? Math.max(0, source.width - indent) : Infinity

    // Break tokens into lines.
    const broken: Token[][] = []
    let current: Token[] = []
    let currentWidth = 0
    const pushToken = (t: Token) => {
      current.push(t)
      currentWidth += t.width
    }
    for (const token of para.tokens) {
      const textWidth = currentWidth + token.width
      if (!token.isSpace && current.some((t) => !t.isSpace) && textWidth > maxWidth + 1e-6) {
        broken.push(current)
        current = []
        currentWidth = 0
      }
      if (!token.isSpace && token.width > maxWidth && current.length === 0) {
        // A word longer than the line: break it between characters.
        for (const part of splitLongToken(token, maxWidth, measure)) {
          if (current.length > 0) {
            broken.push(current)
            current = []
            currentWidth = 0
          }
          pushToken(part)
        }
        continue
      }
      pushToken(token)
    }
    broken.push(current)

    broken.forEach((tokens, li) => {
      const ascent = Math.max(baseMetrics.ascent, ...tokens.map((t) => t.ascent))
      const descent = Math.max(baseMetrics.descent, ...tokens.map((t) => t.descent))
      const height = tokens.length > 0 ? Math.max(...tokens.map((t) => t.lineHeight)) : baseLineHeight
      // Half-leading above and below, like CSS.
      const baseline = y + (height - (ascent + descent)) / 2 + ascent
      let x = 0
      const pieces: TextPiece[] = tokens.map((t) => {
        const piece = { text: t.text, start: t.start, end: t.end, x, width: t.width, isSpace: t.isSpace, style: t.style }
        x += t.width
        return piece
      })
      // Trailing spaces hang outside the line for alignment.
      let width = 0
      for (const p of pieces) if (!p.isSpace) width = p.x + p.width
      const start = tokens[0]?.start ?? (li === 0 ? para.start : broken[li - 1].at(-1)?.end ?? para.start)
      const end = tokens.at(-1)?.end ?? start
      lines.push({
        start,
        end,
        y,
        height,
        baseline,
        x: indent,
        width,
        pieces,
        marker:
          marker && li === 0
            ? { text: marker, x: indent - source.style.fontSize * LIST_INDENT_EM * 0.8, style: pieceStyle(source.style) }
            : undefined,
        paragraphEnd: li === broken.length - 1,
      })
      y += height
    })
  }

  const contentWidth = Math.max(0, ...lines.map((l) => l.x + l.width))
  const contentHeight = y
  const width = source.autoResize === 'width' ? Math.ceil(contentWidth) : source.width
  const height = source.autoResize === 'none' ? source.height : Math.ceil(contentHeight)

  // Horizontal alignment.
  for (const line of lines) {
    const room = width - line.x - line.width
    let shift = 0
    if (source.textAlign === 'center') shift = room / 2
    else if (source.textAlign === 'right') shift = room
    else if (source.textAlign === 'justify' && !line.paragraphEnd && room > 0) {
      const gaps = line.pieces.filter((p, i) => p.isSpace && i < lastWordIndex(line.pieces))
      if (gaps.length > 0) {
        const extra = room / gaps.length
        let add = 0
        for (const p of line.pieces) {
          p.x += add
          if (gaps.includes(p)) {
            p.width += extra
            add += extra
          }
        }
        line.width += room
      }
    }
    line.x += shift
    for (const p of line.pieces) p.x += line.x
  }

  // Vertical alignment inside a fixed box.
  if (source.autoResize === 'none' && source.textVerticalAlign !== 'top') {
    const room = height - contentHeight
    const dy = source.textVerticalAlign === 'middle' ? room / 2 : room
    for (const line of lines) {
      line.y += dy
      line.baseline += dy
    }
  }

  return { lines, width, height, contentWidth, contentHeight }
}

function lastWordIndex(pieces: TextPiece[]): number {
  for (let i = pieces.length - 1; i >= 0; i--) if (!pieces[i].isSpace) return i
  return -1
}

function splitLongToken(token: Token, maxWidth: number, measure: (t: string, s: PieceStyle) => number): Token[] {
  const parts: Token[] = []
  const chars = [...token.text]
  let from = 0
  let offset = token.start
  while (from < chars.length) {
    let to = from + 1
    while (to < chars.length && measure(chars.slice(from, to + 1).join(''), token.style) <= maxWidth) to++
    const text = chars.slice(from, to).join('')
    parts.push({ ...token, text, start: offset, end: offset + text.length, width: measure(text, token.style) })
    offset += text.length
    from = to
  }
  return parts
}

// ---------------------------------------------------------------------------
// Caret and selection geometry (for the text tool, E-05)
// ---------------------------------------------------------------------------

/** x of the caret before character `index` inside a piece. */
function xInPiece(piece: TextPiece, index: number, measurer: TextMeasurer): number {
  if (index <= piece.start) return piece.x
  if (index >= piece.end) return piece.x + piece.width
  const chars = index - piece.start
  const sub = piece.text.slice(0, chars)
  // Justified spaces are stretched evenly.
  if (piece.isSpace) return piece.x + (piece.width * chars) / piece.text.length
  return piece.x + measurer.width(sub, piece.style.font) + piece.style.letterSpacing * [...sub].length
}

function lineOf(layout: TextLayout, index: number): TextLine | undefined {
  // The caret after a line's last character belongs to that line unless the next line starts there.
  for (let i = 0; i < layout.lines.length; i++) {
    const line = layout.lines[i]
    const next = layout.lines[i + 1]
    if (index < line.start) return line
    if (index <= line.end && !(next && next.start === index && index === line.end && !line.paragraphEnd)) return line
  }
  return layout.lines.at(-1)
}

export interface Caret {
  x: number
  y: number
  height: number
}

/** Where the caret goes before character `index`. */
export function caretAt(layout: TextLayout, index: number, measurer: TextMeasurer): Caret {
  const line = lineOf(layout, index)
  if (!line) return { x: 0, y: 0, height: 0 }
  let x = line.x
  for (const piece of line.pieces) {
    if (index >= piece.start && index <= piece.end) {
      x = xInPiece(piece, index, measurer)
      break
    }
    if (index > piece.end) x = piece.x + piece.width
  }
  return { x, y: line.y, height: line.height }
}

/** The character index nearest to a point in node coordinates (for clicks). */
export function indexAtPoint(layout: TextLayout, p: { x: number; y: number }, measurer: TextMeasurer): number {
  const { lines } = layout
  if (lines.length === 0) return 0
  let line = lines[0]
  for (const l of lines) if (p.y >= l.y) line = l
  if (line.pieces.length === 0) return line.start
  let best = line.start
  let bestDist = Infinity
  for (const piece of line.pieces) {
    for (let i = piece.start; i <= piece.end; i++) {
      const d = Math.abs(xInPiece(piece, i, measurer) - p.x)
      if (d < bestDist) {
        bestDist = d
        best = i
      }
    }
  }
  // Clicking after a wrapped line puts the caret before its trailing space.
  if (!line.paragraphEnd && best === line.end && line.pieces.at(-1)?.isSpace) best = line.pieces.at(-1)!.start
  return best
}

/** Rectangles covering characters [start, end), one per line, in node coordinates. */
export function selectionRects(layout: TextLayout, start: number, end: number, measurer: TextMeasurer): Rect[] {
  const from = Math.min(start, end)
  const to = Math.max(start, end)
  const rects: Rect[] = []
  for (const line of layout.lines) {
    // The newline at the end of a paragraph counts as selected space.
    const lineEnd = line.paragraphEnd ? line.end + 1 : line.end
    if (to <= line.start || from >= lineEnd) continue
    const a = Math.max(from, line.start)
    const b = Math.min(to, line.end)
    const x1 = caretInLine(line, a, measurer)
    let x2 = caretInLine(line, b, measurer)
    if (line.paragraphEnd && to > line.end) x2 += (line.pieces.at(-1)?.style.fontSize ?? 8) * 0.3
    rects.push({ minX: x1, minY: line.y, maxX: Math.max(x1, x2), maxY: line.y + line.height })
  }
  return rects
}

function caretInLine(line: TextLine, index: number, measurer: TextMeasurer): number {
  let x = line.x
  for (const piece of line.pieces) {
    if (index >= piece.start && index <= piece.end) return xInPiece(piece, index, measurer)
    if (index > piece.end) x = piece.x + piece.width
  }
  return x
}

// ---------------------------------------------------------------------------
// Measuring with a canvas
// ---------------------------------------------------------------------------

type MeasureContext = Pick<CanvasRenderingContext2D, 'measureText' | 'font'>

/** A measurer on a 2D context; caches widths per font and text. */
export function canvasMeasurer(ctx?: MeasureContext): TextMeasurer {
  const context =
    ctx ??
    ((typeof OffscreenCanvas !== 'undefined'
      ? new OffscreenCanvas(1, 1).getContext('2d')
      : document.createElement('canvas').getContext('2d')) as MeasureContext | null)
  if (!context) throw new Error('Canvas 2D is not available for text measuring')
  const widths = new Map<string, number>()
  const metrics = new Map<string, FontMetrics>()
  return {
    width(text, font) {
      const key = font + '\u0000' + text
      let w = widths.get(key)
      if (w === undefined) {
        context.font = font
        w = context.measureText(text).width
        if (widths.size > 50_000) widths.clear()
        widths.set(key, w)
      }
      return w
    },
    metrics(font) {
      let m = metrics.get(font)
      if (!m) {
        context.font = font
        const tm = context.measureText('Hg')
        const size = Number(/(\d+(?:\.\d+)?)px/.exec(font)?.[1] ?? 16)
        m = {
          ascent: tm.fontBoundingBoxAscent ?? size * 0.8,
          descent: tm.fontBoundingBoxDescent ?? size * 0.2,
        }
        metrics.set(font, m)
      }
      return m
    },
  }
}

