/**
 * Editing a text node on the canvas (E-05). A transparent textarea over the
 * canvas takes the keyboard, IME and clipboard; every change is spliced into
 * the node (keeping runs and lists) and the box is resized to fit. The canvas
 * draws the text; this draws the caret and the selected range on the overlay.
 */
import { applyToPoint, boxCorners, caretAt, indexAtPoint, invert, selectionRects, type TextLayout, type TextMeasurer, type Viewport } from '../canvas'
import type { NodePatch } from '../doc/file.ts'
import type { NodeId, TextNode, TextStyle, Vec2 } from '../doc/schema.ts'
import { SELECTION_COLOR } from './overlay.ts'
import { applyStyle, diffText, setListType, spliceText, styleAt } from './text-edit.ts'
import type { ToolContext } from './tools/types.ts'
import type { ListType, TextAlign } from '../doc/schema.ts'

export interface TextEditorContext extends ToolContext {
  /** Where the textarea lives (the canvas host). */
  host: HTMLElement
  /** The layout the renderer uses for a node. */
  layout: (node: TextNode) => TextLayout
  measurer: TextMeasurer
  /** Called when editing starts or stops. */
  onChange?: () => void
}

const BLINK_MS = 530

/** The size a text node gets from its layout, by its auto-resize mode. */
export function autoSize(node: TextNode, layout: TextLayout): { width?: number; height?: number } {
  if (node.autoResize === 'width') return { width: Math.max(1, Math.ceil(layout.width)), height: Math.ceil(layout.height) }
  if (node.autoResize === 'height') return { height: Math.ceil(layout.height) }
  return {}
}

export class TextEditor {
  private readonly ctx: TextEditorContext
  private readonly textarea: HTMLTextAreaElement
  private id: NodeId | null = null
  private dragAnchor: number | null = null
  private blinkTimer = 0
  private caretOn = true
  /** Style for the next typed characters (Mod+B with no range). */
  private pendingStyle: Partial<TextStyle> | null = null

  constructor(ctx: TextEditorContext) {
    this.ctx = ctx
    const ta = document.createElement('textarea')
    ta.setAttribute('aria-label', 'Text')
    ta.spellcheck = false
    // One textarea line per paragraph, so Home and End act on whole paragraphs.
    ta.wrap = 'off'
    Object.assign(ta.style, {
      position: 'absolute',
      left: '0',
      top: '0',
      width: '4000px',
      height: '1px',
      whiteSpace: 'pre',
      overflow: 'hidden',
      opacity: '0',
      resize: 'none',
      border: '0',
      padding: '0',
      pointerEvents: 'none',
    })
    ta.addEventListener('input', this.onInput)
    ta.addEventListener('keydown', this.onKeyDown)
    ta.addEventListener('blur', this.onBlur)
    // Chromium fires selectionchange on the textarea, others on the document.
    ta.addEventListener('selectionchange', this.onSelectionChange)
    ta.addEventListener('keyup', this.onSelectionChange)
    document.addEventListener('selectionchange', this.onSelectionChange)
    this.textarea = ta
  }

  get editing(): NodeId | null {
    return this.id
  }

  /** The selected range in the text while editing. */
  get range(): { start: number; end: number } | null {
    if (!this.id) return null
    return { start: this.textarea.selectionStart, end: this.textarea.selectionEnd }
  }

  private node(): TextNode | null {
    if (!this.id) return null
    const node = this.ctx.file.node(this.id)
    return node?.type === 'text' ? node : null
  }

  /** Starts editing a text node. `at` is a world point for the caret, or 'all' to select everything. */
  start(id: NodeId, at: Vec2 | 'all' = 'all'): void {
    if (this.id && this.id !== id) this.stop()
    const node = this.ctx.file.node(id)
    if (node?.type !== 'text') return
    this.id = id
    this.ctx.selection.set([id])
    if (!this.textarea.isConnected) this.ctx.host.append(this.textarea)
    this.textarea.value = node.characters
    this.textarea.focus({ preventScroll: true })
    if (at === 'all') this.textarea.setSelectionRange(0, node.characters.length)
    else {
      const i = this.indexAt(node, at)
      this.textarea.setSelectionRange(i, i)
    }
    this.restartBlink()
    this.ctx.onChange?.()
    this.ctx.invalidate()
  }

  /** Stops editing; an empty text node is removed. */
  stop(): void {
    const node = this.node()
    const id = this.id
    this.id = null
    this.dragAnchor = null
    this.pendingStyle = null
    window.clearInterval(this.blinkTimer)
    this.textarea.blur()
    this.textarea.remove()
    if (id && node && node.characters.trim() === '' && this.ctx.file.has(id)) {
      this.ctx.selection.clear()
      this.ctx.file.remove(id)
    }
    this.ctx.onChange?.()
    this.ctx.invalidate()
  }

  /**
   * A pointer down while editing. Returns true when it lands in the edited
   * node (the caret moves there); otherwise editing stops and the caller
   * handles the pointer as usual.
   */
  pointerDown(world: Vec2, shift: boolean, clicks: number): boolean {
    const node = this.node()
    if (!node || !this.id) return false
    const local = this.toLocal(world)
    if (!local || local.x < -4 || local.y < -4 || local.x > node.width + 4 || local.y > node.height + 4) {
      this.stop()
      return false
    }
    const i = indexAtPoint(this.ctx.layout(node), local, this.ctx.measurer)
    if (clicks >= 2) {
      const [a, b] = wordAt(node.characters, i)
      this.textarea.setSelectionRange(a, b)
      this.dragAnchor = null
    } else {
      const anchor = shift ? this.textarea.selectionStart : i
      this.setRange(anchor, i)
      this.dragAnchor = anchor
    }
    this.textarea.focus({ preventScroll: true })
    this.restartBlink()
    return true
  }

  pointerMove(world: Vec2): void {
    const node = this.node()
    if (!node || this.dragAnchor === null) return
    const local = this.toLocal(world)
    if (!local) return
    this.setRange(this.dragAnchor, indexAtPoint(this.ctx.layout(node), local, this.ctx.measurer))
  }

  pointerUp(): void {
    this.dragAnchor = null
  }

  /** Applies a style to the selected range, or to the whole node when nothing is selected or not editing. */
  applyStyle(id: NodeId, patch: Partial<TextStyle>): void {
    const node = this.ctx.file.node(id)
    if (node?.type !== 'text') return
    const range = this.id === id ? this.range : null
    const start = range?.start ?? 0
    const end = range?.end ?? node.characters.length
    const next = { ...node, ...applyStyle(node, start, end, patch) }
    this.write(id, { style: next.style, runs: next.runs, ...autoSize(next, this.ctx.layout(next)) })
  }

  setListType(id: NodeId, listType: ListType): void {
    const node = this.ctx.file.node(id)
    if (node?.type !== 'text') return
    const range = this.id === id ? this.range : null
    const paragraphs = setListType(node, range?.start ?? 0, range?.end ?? node.characters.length, listType)
    const next = { ...node, paragraphs }
    this.write(id, { paragraphs, ...autoSize(next, this.ctx.layout(next)) })
  }

  setAlign(id: NodeId, textAlign: TextAlign): void {
    this.write(id, { textAlign })
  }

  dispose(): void {
    if (this.id) this.stop()
    window.clearInterval(this.blinkTimer)
    this.textarea.removeEventListener('input', this.onInput)
    this.textarea.removeEventListener('keydown', this.onKeyDown)
    this.textarea.removeEventListener('blur', this.onBlur)
    this.textarea.removeEventListener('selectionchange', this.onSelectionChange)
    this.textarea.removeEventListener('keyup', this.onSelectionChange)
    document.removeEventListener('selectionchange', this.onSelectionChange)
    this.textarea.remove()
  }

  /** Caret and selected range, in CSS pixels of the canvas host. */
  drawOverlay(ctx: CanvasRenderingContext2D, viewport: Viewport): void {
    const node = this.node()
    const range = this.range
    if (!node || !range || !this.id) return
    const layout = this.ctx.layout(node)
    const world = this.ctx.scene.worldMatrix(this.id)
    const toScreen = (p: Vec2) => viewport.worldToScreen(applyToPoint(world, p))
    ctx.save()
    // Outline of the box being edited.
    ctx.strokeStyle = SELECTION_COLOR
    ctx.lineWidth = 1
    const corners = boxCorners(world, node.width, node.height).map((p) => viewport.worldToScreen(p))
    ctx.beginPath()
    corners.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)))
    ctx.closePath()
    ctx.stroke()
    if (range.start !== range.end) {
      ctx.fillStyle = 'rgba(13, 153, 255, 0.3)'
      for (const r of selectionRects(layout, range.start, range.end, this.ctx.measurer)) {
        const pts = [
          toScreen({ x: r.minX, y: r.minY }),
          toScreen({ x: r.maxX, y: r.minY }),
          toScreen({ x: r.maxX, y: r.maxY }),
          toScreen({ x: r.minX, y: r.maxY }),
        ]
        ctx.beginPath()
        pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)))
        ctx.closePath()
        ctx.fill()
      }
    } else if (this.caretOn) {
      const caret = caretAt(layout, range.end, this.ctx.measurer)
      const height = caret.height || styleAt(node, range.end).fontSize * 1.2
      const a = toScreen({ x: caret.x, y: caret.y })
      const b = toScreen({ x: caret.x, y: caret.y + height })
      ctx.strokeStyle = SELECTION_COLOR
      ctx.lineWidth = 1.5
      ctx.beginPath()
      ctx.moveTo(a.x, a.y)
      ctx.lineTo(b.x, b.y)
      ctx.stroke()
      this.placeTextarea(a)
    }
    ctx.restore()
  }

  private write(id: NodeId, patch: Partial<TextNode>): void {
    this.ctx.file.update<'text'>(id, patch as NodePatch<'text'>)
    // A panel button took the focus; give it back so typing goes on.
    if (this.id === id && document.activeElement !== this.textarea) this.textarea.focus({ preventScroll: true })
    this.ctx.invalidate()
  }

  /** Stops editing and selects the node, as Escape does. */
  finish(): void {
    const id = this.id
    if (!id) return
    this.stop()
    if (this.ctx.file.has(id)) this.ctx.selection.set([id])
  }

  private toLocal(world: Vec2): Vec2 | null {
    if (!this.id) return null
    const inv = invert(this.ctx.scene.worldMatrix(this.id))
    return inv ? applyToPoint(inv, world) : null
  }

  private indexAt(node: TextNode, world: Vec2): number {
    const local = this.toLocal(world)
    return local ? indexAtPoint(this.ctx.layout(node), local, this.ctx.measurer) : node.characters.length
  }

  private setRange(anchor: number, focus: number): void {
    if (focus >= anchor) this.textarea.setSelectionRange(anchor, focus, 'forward')
    else this.textarea.setSelectionRange(focus, anchor, 'backward')
    this.ctx.invalidate()
  }

  /** Keeps the (invisible) textarea at the caret, so IME popups appear there. */
  private placeTextarea(p: Vec2): void {
    this.textarea.style.left = `${Math.round(p.x)}px`
    this.textarea.style.top = `${Math.round(p.y)}px`
  }

  private restartBlink(): void {
    window.clearInterval(this.blinkTimer)
    this.caretOn = true
    this.blinkTimer = window.setInterval(() => {
      this.caretOn = !this.caretOn
      this.ctx.invalidate()
    }, BLINK_MS)
  }

  private readonly onInput = () => {
    const node = this.node()
    if (!node || !this.id) return
    const change = diffText(node.characters, this.textarea.value)
    let content = spliceText(node, change.start, change.end, change.insert)
    if (this.pendingStyle && change.insert) {
      const styled = applyStyle({ ...node, ...content }, change.start, change.start + change.insert.length, this.pendingStyle)
      content = { ...content, runs: styled.runs }
    }
    this.pendingStyle = null
    const next = { ...node, ...content }
    this.write(this.id, { ...content, ...autoSize(next, this.ctx.layout(next)) })
    this.restartBlink()
  }

  private readonly onKeyDown = (e: KeyboardEvent) => {
    const node = this.node()
    if (!node || !this.id) return
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      this.finish()
      return
    }
    const mod = /mac|iphone|ipad/i.test(navigator.platform) ? e.metaKey : e.ctrlKey
    if (!mod) return
    const key = e.key.toLowerCase()
    const range = this.range!
    const current = styleAt(node, Math.max(range.start, range.end - 1))
    let patch: Partial<TextStyle> | null = null
    if (key === 'b') patch = { fontWeight: current.fontWeight >= 600 ? 400 : 700 }
    else if (key === 'i') patch = { italic: !current.italic }
    else if (key === 'u') patch = { textDecoration: current.textDecoration === 'underline' ? 'none' : 'underline' }
    if (!patch) return
    e.preventDefault()
    if (range.start === range.end) this.pendingStyle = { ...this.pendingStyle, ...patch }
    else this.applyStyle(this.id, patch)
  }

  private readonly onBlur = () => {
    // Focus moved to a panel input: keep editing, so its change applies to the range.
  }

  private readonly onSelectionChange = () => {
    if (this.id && document.activeElement === this.textarea) {
      this.restartBlink()
      this.ctx.invalidate()
    }
  }
}

/** The word around an index, for double click. */
export function wordAt(text: string, index: number): [number, number] {
  const isWord = (c: string | undefined) => c !== undefined && /[\p{L}\p{N}_]/u.test(c)
  let a = index
  let b = index
  if (!isWord(text[index]) && isWord(text[index - 1])) a = b = index - 1
  while (a > 0 && isWord(text[a - 1])) a--
  while (b < text.length && isWord(text[b])) b++
  return [a, Math.max(a, b)]
}
