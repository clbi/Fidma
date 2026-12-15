import { createContext } from 'react'
import type { ShortcutRegistry } from './shortcuts.ts'
import type { EditorStore } from './store.ts'

export interface EditorContextValue {
  store: EditorStore
  shortcuts: ShortcutRegistry
}

export const EditorContext = createContext<EditorContextValue | null>(null)
