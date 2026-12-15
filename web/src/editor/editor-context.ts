import { createContext } from 'react'
import type { ShortcutRegistry } from './shortcuts.ts'
import type { EditorStore } from './store.ts'
import type { FramePreset } from './tools/frame-presets.ts'

export interface CanvasActions {
  addFramePreset: (preset: FramePreset) => void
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
}

export interface EditorContextValue {
  store: EditorStore
  shortcuts: ShortcutRegistry
  actions: EditorActions
}

export const EditorContext = createContext<EditorContextValue | null>(null)
