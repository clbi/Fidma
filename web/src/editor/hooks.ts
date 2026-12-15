import { useContext, useEffect, useLayoutEffect, useRef } from 'react'
import { EditorContext, type EditorContextValue } from './editor-context.ts'
import type { Shortcut } from './shortcuts.ts'

export function useEditor(): EditorContextValue {
  const value = useContext(EditorContext)
  if (!value) throw new Error('useEditor must be used inside <EditorProvider>')
  return value
}

/**
 * Registers shortcuts while the calling component is mounted. The handlers
 * may change between renders; the shortcuts are re-registered only when an
 * id or key combination changes.
 */
export function useShortcuts(list: Shortcut[]) {
  const { shortcuts } = useEditor()
  const latest = useRef(list)
  useLayoutEffect(() => {
    latest.current = list
  })
  const signature = list.map((s) => `${s.id}=${s.keys}`).join(',')
  useEffect(() => {
    const removers = latest.current.map((s, i) =>
      shortcuts.register({
        ...s,
        run: (event) => latest.current[i].run(event),
        when: () => latest.current[i].when?.() ?? true,
      }),
    )
    return () => removers.forEach((remove) => remove())
  }, [shortcuts, signature])
}
