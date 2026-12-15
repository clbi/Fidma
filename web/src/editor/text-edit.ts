/**
 * Pure editing of text node content (E-05): splicing characters while
 * keeping style runs and list paragraphs in place, applying styles to a
 * range, and list types per paragraph. Indexes are UTF-16 code units, as in
 * the schema.
 */
import type { ListType, ParagraphStyle, TextNode, TextRun, TextStyle } from '../doc/schema.ts'

export type TextContent = Pick<TextNode, 'characters' | 'runs' | 'paragraphs'>

/** The change from one string to another: replace [start, end) of `a` with `insert`. */
export function diffText(a: string, b: string): { start: number; end: number; insert: string } {
  let start = 0
  const max = Math.min(a.length, b.length)
  while (start < max && a.charCodeAt(start) === b.charCodeAt(start)) start++
  let suffix = 0
  while (suffix < max - start && a.charCodeAt(a.length - 1 - suffix) === b.charCodeAt(b.length - 1 - suffix)) suffix++
  return { start, end: a.length - suffix, insert: b.slice(start, b.length - suffix) }
}

/** Paragraph ranges [start, end) of a text, end before the '\n'. */
export function paragraphRanges(characters: string): Array<{ start: number; end: number }> {
  const out: Array<{ start: number; end: number }> = []
  let start = 0
  for (;;) {
    const nl = characters.indexOf('\n', start)
    if (nl < 0) {
      out.push({ start, end: characters.length })
      return out
    }
    out.push({ start, end: nl })
    start = nl + 1
  }
}

/** Same lookup as the layout (canvas/text.ts). */
function paragraphAt(paragraphs: readonly ParagraphStyle[], index: number): ParagraphStyle | undefined {
  return paragraphs.find((p) => p.start <= index && index < Math.max(p.end, p.start + 1))
}

/** One entry per list paragraph, from a style lookup per paragraph start. */
function buildParagraphs(characters: string, styleOf: (start: number) => ParagraphStyle | undefined): ParagraphStyle[] {
  const out: ParagraphStyle[] = []
  for (const range of paragraphRanges(characters)) {
    const style = styleOf(range.start)
    if (style && style.listType !== 'none') out.push({ ...range, listType: style.listType, indent: style.indent })
  }
  return out
}

/**
 * Replaces characters [start, end) with `insert`. Runs move with the text;
 * typed text takes the style of the run it follows. New paragraphs (typed
 * line breaks) continue the list of the paragraph they split.
 */
export function spliceText(content: TextContent, start: number, end: number, insert: string): TextContent {
  const ins = insert.length
  const delta = ins - (end - start)
  const characters = content.characters.slice(0, start) + insert + content.characters.slice(end)
  const mapStart = (s: number) => (s < start ? s : s >= end ? s + delta : start + ins)
  const mapEnd = (e: number) => (e < start ? e : e >= end ? e + delta : start + ins)
  const runs: TextRun[] = []
  for (const run of content.runs) {
    const s = mapStart(run.start)
    const e = mapEnd(run.end)
    if (e > s) runs.push({ start: s, end: Math.min(e, characters.length), style: run.style })
  }
  const paragraphs = buildParagraphs(characters, (ps) => {
    if (ps <= start) return paragraphAt(content.paragraphs, ps)
    if (ps >= start + ins) return paragraphAt(content.paragraphs, ps - delta)
    // A paragraph made by a typed line break: the one the caret was in, its end included.
    return content.paragraphs.find((p) => p.start <= start && start <= p.end)
  })
  return { characters, runs: mergeRuns(runs), paragraphs }
}

function sameStyle(a: Partial<TextStyle>, b: Partial<TextStyle>): boolean {
  return JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b))
}

function sortKeys(o: object): object {
  return Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)))
}

/** Sorts runs, drops empty ones and joins neighbours with the same style. */
export function mergeRuns(runs: readonly TextRun[]): TextRun[] {
  const out: TextRun[] = []
  for (const run of [...runs].sort((a, b) => a.start - b.start)) {
    if (run.end <= run.start || Object.keys(run.style).length === 0) continue
    const prev = out.at(-1)
    if (prev && prev.end === run.start && sameStyle(prev.style, run.style)) prev.end = run.end
    else out.push({ ...run, style: { ...run.style } })
  }
  return out
}

/** The style in effect at a character (the one before `index` when it is a caret position). */
export function styleAt(node: Pick<TextNode, 'style' | 'runs'>, index: number): TextStyle {
  let style = node.style
  for (const run of node.runs) if (run.start <= index && index < run.end) style = { ...style, ...run.style }
  return style
}

/**
 * Applies a style patch to characters [start, end). An empty range, or the
 * whole text, changes the node's style and drops the patched keys from
 * every run, so the change shows everywhere.
 */
export function applyStyle(
  node: Pick<TextNode, 'characters' | 'style' | 'runs'>,
  start: number,
  end: number,
  patch: Partial<TextStyle>,
): Pick<TextNode, 'style' | 'runs'> {
  const from = Math.max(0, Math.min(start, end))
  const to = Math.min(node.characters.length, Math.max(start, end))
  const keys = Object.keys(patch) as Array<keyof TextStyle>
  if (to <= from || (from === 0 && to === node.characters.length)) {
    const runs = node.runs.map((run) => {
      const style = { ...run.style }
      for (const key of keys) delete style[key]
      return { ...run, style }
    })
    return { style: { ...node.style, ...patch }, runs: mergeRuns(runs) }
  }
  // Cut runs at the range edges, patch what is inside, fill the gaps.
  const pieces: TextRun[] = []
  for (const run of node.runs) {
    const cuts = [run.start, ...[from, to].filter((c) => c > run.start && c < run.end), run.end]
    for (let i = 0; i < cuts.length - 1; i++) pieces.push({ start: cuts[i], end: cuts[i + 1], style: run.style })
  }
  let cursor = from
  for (const piece of [...pieces].sort((a, b) => a.start - b.start)) {
    if (piece.end <= from || piece.start >= to) continue
    if (piece.start > cursor) pieces.push({ start: cursor, end: piece.start, style: {} })
    cursor = Math.max(cursor, piece.end)
  }
  if (cursor < to) pieces.push({ start: cursor, end: to, style: {} })
  const runs = pieces.map((p) => (p.start >= from && p.end <= to ? { ...p, style: { ...p.style, ...patch } } : p))
  return { style: node.style, runs: mergeRuns(runs) }
}

/** Sets the list type of every paragraph that [start, end] touches. */
export function setListType(
  node: Pick<TextNode, 'characters' | 'paragraphs'>,
  start: number,
  end: number,
  listType: ListType,
): ParagraphStyle[] {
  const from = Math.min(start, end)
  const to = Math.max(start, end)
  const ranges = paragraphRanges(node.characters)
  return buildParagraphs(node.characters, (ps) => {
    const range = ranges.find((r) => r.start === ps)!
    const touched = range.start <= to && range.end >= from
    const current = paragraphAt(node.paragraphs, ps)
    if (!touched) return current
    return { start: range.start, end: range.end, listType, indent: current?.indent ?? 0 }
  })
}

/** The list type shared by the paragraphs [start, end] touches, or 'none' when mixed or none. */
export function listTypeAt(node: Pick<TextNode, 'characters' | 'paragraphs'>, start: number, end: number): ListType {
  const from = Math.min(start, end)
  const to = Math.max(start, end)
  const types = new Set(
    paragraphRanges(node.characters)
      .filter((r) => r.start <= to && r.end >= from)
      .map((r) => paragraphAt(node.paragraphs, r.start)?.listType ?? 'none'),
  )
  return types.size === 1 ? [...types][0] : 'none'
}
