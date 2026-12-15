import type { ReactNode } from 'react'
import { useEditor } from './hooks.ts'
import { useEditorState } from './store.ts'
import { tools, type ToolId } from './toolbar.ts'

export type MobileDrawer = 'left' | 'right' | null

/** Tools that do not change the document, for view-only files. */
const VIEW_TOOLS: readonly ToolId[] = ['hand', 'comment']

/**
 * The bar at the bottom of the editor on phones: the layers and properties
 * panels open from its ends, and the tools scroll between them.
 */
export function MobileBar({
  drawer,
  onDrawer,
  readOnly,
  rightLabel,
}: {
  drawer: MobileDrawer
  onDrawer: (drawer: MobileDrawer) => void
  readOnly: boolean
  /** What the right panel shows: properties, or comments with the comment tool. */
  rightLabel: string
}) {
  const { store, actions } = useEditor()
  const active = useEditorState(store, (s) => s.tool)
  const shown = readOnly ? tools.filter((t) => VIEW_TOOLS.includes(t.id)) : tools
  const toggle = (side: 'left' | 'right') => onDrawer(drawer === side ? null : side)
  const panelButton = (side: 'left' | 'right', label: string) => (
    <button
      type="button"
      aria-pressed={drawer === side}
      onClick={() => toggle(side)}
      className={`h-10 shrink-0 rounded px-3 text-xs font-medium ${drawer === side ? 'bg-slate-700 text-white' : 'text-slate-200'}`}
    >
      {label}
    </button>
  )
  return (
    <nav aria-label="Editor" className="flex h-14 shrink-0 items-center gap-1 border-t border-slate-800 bg-slate-900 px-1 pb-[env(safe-area-inset-bottom)] text-slate-100">
      {panelButton('left', 'Layers')}
      <div role="toolbar" aria-label="Tools" className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto">
        {shown.map((tool) => (
          <button
            key={tool.id}
            type="button"
            aria-pressed={active === tool.id}
            onClick={() => store.set({ tool: tool.id })}
            className={`h-10 shrink-0 rounded px-3 text-xs ${active === tool.id ? 'bg-sky-600 text-white' : 'text-slate-300'}`}
          >
            {tool.label}
          </button>
        ))}
        {!readOnly && (
          <button type="button" onClick={() => actions.placeImages()} className="h-10 shrink-0 rounded px-3 text-xs text-slate-300">
            Image
          </button>
        )}
      </div>
      {panelButton('right', rightLabel)}
    </nav>
  )
}

/** On phones a panel floats over the canvas from its side; elsewhere it sits beside it. */
export function PanelSlot({ narrow, side, children }: { narrow: boolean; side: 'left' | 'right'; children: ReactNode }) {
  if (!narrow) return children
  return (
    <div className={`absolute inset-y-0 ${side === 'left' ? 'left-0' : 'right-0'} z-30 flex max-w-[90vw] overflow-hidden shadow-2xl [&>aside]:max-w-full`}>
      {children}
    </div>
  )
}
