// UI state of the editor shell: active tool and which panels are shown.
// Document state lives in the Yjs doc (D-02), not here.
import { useSyncExternalStore } from 'react'
import type { NodeId } from '../doc/schema.ts'
import type { ToolId } from './toolbar.ts'

export type RightTab = 'design' | 'prototype' | 'inspect' | 'history' | 'assistant'

export interface EditorUIState {
  tool: ToolId
  showUI: boolean
  rightTab: RightTab
  /** The text node being edited on the canvas, if any. */
  editingText: NodeId | null
  /** True when this person may only view the file (its room says so). */
  readOnly: boolean
}

export interface EditorStore {
  get(): EditorUIState
  set(patch: Partial<EditorUIState>): void
  subscribe(listener: () => void): () => void
}

export function createEditorStore(initial: Partial<EditorUIState> = {}): EditorStore {
  let state: EditorUIState = { tool: 'move', showUI: true, rightTab: 'design', editingText: null, readOnly: false, ...initial }
  const listeners = new Set<() => void>()
  return {
    get: () => state,
    set(patch) {
      state = { ...state, ...patch }
      for (const l of listeners) l()
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

export function useEditorState<T>(store: EditorStore, select: (s: EditorUIState) => T): T {
  return useSyncExternalStore(store.subscribe, () => select(store.get()))
}
