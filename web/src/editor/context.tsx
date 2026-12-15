import { useEffect, useState, type ReactNode } from 'react'
import { EditorActions, EditorContext, type EditorContextValue } from './editor-context.ts'
import { ShortcutRegistry } from './shortcuts.ts'
import { createEditorStore } from './store.ts'

/**
 * Owns the editor's UI store and shortcut registry, and routes window
 * keydown events to the registry while the editor is mounted.
 */
export function EditorProvider({ children, mac }: { children: ReactNode; mac?: boolean }) {
  const [value] = useState<EditorContextValue>(() => ({
    store: createEditorStore(),
    shortcuts: new ShortcutRegistry({ mac }),
    actions: new EditorActions(),
  }))
  const { shortcuts } = value

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => shortcuts.handle(event)
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [shortcuts])

  return <EditorContext value={value}>{children}</EditorContext>
}
