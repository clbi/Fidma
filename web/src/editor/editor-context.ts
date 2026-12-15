import { createContext } from 'react'
import type { ShortcutRegistry } from './shortcuts.ts'
import type { EditorStore } from './store.ts'
import type { ListType, NodeId, TextAlign, TextStyle } from '../doc/schema.ts'
import type { FramePreset } from './tools/frame-presets.ts'
import type { BooleanOperation } from '../canvas'

export interface CanvasActions {
  addFramePreset: (preset: FramePreset) => void
  flatten: () => void
  boolean: (op: BooleanOperation) => void
  textStyle: (id: NodeId, patch: Partial<TextStyle>) => void
  textList: (id: NodeId, listType: ListType) => void
  textAlign: (id: NodeId, align: TextAlign) => void
  /** The text node being edited and its selected range. */
  textEditing: () => { id: NodeId; start: number; end: number } | null
}

/** Commands the open canvas offers to panels. They do nothing while no canvas is mounted. */
export class EditorActions {
  private canvas: CanvasActions | null = null

  /** Called by the canvas when it mounts; returns a function to call when it unmounts. */
  attach(canvas: CanvasActions): () => void {
    this.canvas = canvas
    return () => {
      if (this.canvas === canvas) this.canvas = null
    }
  }

  get ready(): boolean {
    return this.canvas !== null
  }

  addFramePreset(preset: FramePreset): void {
    this.canvas?.addFramePreset(preset)
  }

  /** Turns the selected shapes into editable vectors. */
  flatten(): void {
    this.canvas?.flatten()
  }

  /** Combines the selected shapes into one vector. */
  boolean(op: BooleanOperation): void {
    this.canvas?.boolean(op)
  }

  textStyle(id: NodeId, patch: Partial<TextStyle>): void {
    this.canvas?.textStyle(id, patch)
  }

  textList(id: NodeId, listType: ListType): void {
    this.canvas?.textList(id, listType)
  }

  textAlign(id: NodeId, align: TextAlign): void {
    this.canvas?.textAlign(id, align)
  }

  textEditing(): { id: NodeId; start: number; end: number } | null {
    return this.canvas?.textEditing() ?? null
  }
}

export interface EditorContextValue {
  store: EditorStore
  shortcuts: ShortcutRegistry
  actions: EditorActions
}

export const EditorContext = createContext<EditorContextValue | null>(null)
