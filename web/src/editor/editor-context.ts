import { createContext } from 'react'
import type { ShortcutRegistry } from './shortcuts.ts'
import type { EditorStore } from './store.ts'
import type { ListType, NodeId, TextAlign, TextStyle } from '../doc/schema.ts'
import type { FramePreset } from './tools/frame-presets.ts'
import type { BooleanOperation } from '../canvas'
import type { Alignment, PlacementField } from './properties.ts'
import type { DropTarget } from './layers.ts'

export interface CanvasActions {
  addFramePreset: (preset: FramePreset) => void
  flatten: () => void
  boolean: (op: BooleanOperation) => void
  textStyle: (id: NodeId, patch: Partial<TextStyle>) => void
  textList: (id: NodeId, listType: ListType) => void
  textAlign: (id: NodeId, align: TextAlign) => void
  /** The text node being edited and its selected range. */
  textEditing: () => { id: NodeId; start: number; end: number } | null
  align: (align: Alignment) => void
  distribute: (axis: 'horizontal' | 'vertical') => void
  setPlacement: (key: PlacementField, value: number, opts: { keepRatio?: boolean }) => void
  moveLayers: (ids: readonly NodeId[], target: DropTarget) => boolean
  placeImages: () => void
  chooseImage: () => Promise<string | null>
  createComponent: () => void
  addAutoLayout: () => void
  detachInstance: () => void
  insertInstance: (componentId: NodeId, fileId: string | null) => void
  reveal: (ids: readonly NodeId[]) => void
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

  /** Aligns the selection (one layer: to its parent frame). */
  align(align: Alignment): void {
    this.canvas?.align(align)
  }

  /** Spaces three or more selected layers evenly. */
  distribute(axis: 'horizontal' | 'vertical'): void {
    this.canvas?.distribute(axis)
  }

  /** Opens the file picker and places the chosen images in the middle of the view. */
  placeImages(): void {
    this.canvas?.placeImages()
  }

  /** Opens the file picker for one image and stores it; resolves with its hash, or null. */
  chooseImage(): Promise<string | null> {
    return this.canvas?.chooseImage() ?? Promise.resolve(null)
  }

  /** Makes a component from the selection (S-01). */
  createComponent(): void {
    this.canvas?.createComponent()
  }

  /** Turns on auto layout for the selection (S-03). */
  addAutoLayout(): void {
    this.canvas?.addAutoLayout()
  }

  /** Turns the selected instances into frames. */
  detachInstance(): void {
    this.canvas?.detachInstance()
  }

  /** Places an instance of a component in the middle of the view and selects it. */
  insertInstance(componentId: NodeId, fileId: string | null = null): void {
    this.canvas?.insertInstance(componentId, fileId)
  }

  /** Selects nodes and brings them into view. */
  reveal(ids: readonly NodeId[]): void {
    this.canvas?.reveal(ids)
  }

  /** Moves layers in the tree (layers panel), keeping them in place on the canvas. */
  moveLayers(ids: readonly NodeId[], target: DropTarget): boolean {
    return this.canvas?.moveLayers(ids, target) ?? false
  }

  /** Sets X, Y, width, height or rotation of the selection. */
  setPlacement(key: PlacementField, value: number, opts: { keepRatio?: boolean } = {}): void {
    this.canvas?.setPlacement(key, value, opts)
  }
}

export interface EditorContextValue {
  store: EditorStore
  shortcuts: ShortcutRegistry
  actions: EditorActions
}

export const EditorContext = createContext<EditorContextValue | null>(null)
