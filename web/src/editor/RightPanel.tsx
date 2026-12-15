import { useEditor } from './hooks.ts'
import { useEditorState, type RightTab } from './store.ts'
import { FRAME_PRESETS } from './tools/frame-presets.ts'
import type { FileDoc } from '../doc/file.ts'
import type { Selection } from './selection.ts'
import { TextPanel } from './TextPanel.tsx'
import { PathPanel } from './PathPanel.tsx'
import { useNode, useSelection } from './use-doc.ts'

const tabs: { id: RightTab; label: string }[] = [
  { id: 'design', label: 'Design' },
  { id: 'prototype', label: 'Prototype' },
  { id: 'inspect', label: 'Inspect' },
]

// Design, prototype and inspect tabs (E-09 fills in the design tab).
export function RightPanel({ file, selection }: { file: FileDoc | null; selection: Selection }) {
  const { store, actions } = useEditor()
  const selected = useSelection(selection)
  const node = useNode(file, selected.length === 1 ? selected[0] : null)
  const tab = useEditorState(store, (s) => s.rightTab)
  const tool = useEditorState(store, (s) => s.tool)
  if (tool === 'frame') {
    return (
      <aside aria-label="Properties" className="flex w-64 shrink-0 flex-col border-l border-slate-200 bg-white text-sm">
        <h2 className="border-b border-slate-200 px-3 py-2 text-xs font-semibold text-slate-900">Frame</h2>
        <ul aria-label="Frame presets" className="flex-1 overflow-auto py-1">
          {FRAME_PRESETS.map((preset, i) => (
            <li key={preset.name}>
              {(i === 0 || FRAME_PRESETS[i - 1].group !== preset.group) && (
                <p className="px-3 pb-1 pt-3 text-xs font-semibold uppercase tracking-wide text-slate-500">{preset.group}</p>
              )}
              <button
                type="button"
                onClick={() => actions.addFramePreset(preset)}
                className="flex w-full justify-between px-3 py-1 text-left text-slate-700 hover:bg-slate-100"
              >
                <span>{preset.name}</span>
                <span className="text-slate-400">
                  {preset.width} × {preset.height}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </aside>
    )
  }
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
      <div role="tabpanel" className="flex-1 overflow-auto text-slate-400">
        {tab === 'design' && node?.type === 'text' ? (
          <TextPanel node={node} />
        ) : tab === 'design' && selected.length > 0 ? (
          <PathPanel count={selected.length} />
        ) : (
          <p className="p-3">Select a layer to see its properties</p>
        )}
      </div>
    </aside>
  )
}
