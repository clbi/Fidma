import { useEditor } from './hooks.ts'
import { useEditorState, type RightTab } from './store.ts'

const tabs: { id: RightTab; label: string }[] = [
  { id: 'design', label: 'Design' },
  { id: 'prototype', label: 'Prototype' },
  { id: 'inspect', label: 'Inspect' },
]

// Design, prototype and inspect tabs (E-09 fills in the design tab).
export function RightPanel() {
  const { store } = useEditor()
  const tab = useEditorState(store, (s) => s.rightTab)
  return (
    <aside aria-label="Properties" className="flex w-64 shrink-0 flex-col border-l border-slate-200 bg-white text-sm">
      <div role="tablist" className="flex gap-1 border-b border-slate-200 px-2">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => store.set({ rightTab: t.id })}
            className={`px-2 py-2 text-xs font-medium ${
              tab === t.id ? 'border-b-2 border-slate-900 text-slate-900' : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" className="flex-1 overflow-auto p-3 text-slate-400">
        Select a layer to see its properties
      </div>
    </aside>
  )
}
