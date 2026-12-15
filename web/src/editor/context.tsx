import { useEffect, useState, type ReactNode } from 'react'
import { EditorActions, EditorContext, type EditorContextValue } from './editor-context.ts'
import { ShortcutRegistry } from './shortcuts.ts'
import { createEditorStore } from './store.ts'
import { COARSE_QUERY, matchesMedia } from '../ui/media.ts'

/**
 * Owns the editor's UI store and shortcut registry, and routes window
 * keydown events to the registry while the editor is mounted.
 */
export function EditorProvider({ children, mac }: { children: ReactNode; mac?: boolean }) {
  const [value] = useState<EditorContextValue>(() => ({
    // On touch screens a finger pans the view until another tool is picked.
    store: createEditorStore(matchesMedia(COARSE_QUERY) ? { tool: 'hand' } : {}),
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
