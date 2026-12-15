import { useEditor } from './hooks.ts'
import { useEditorState, type RightTab } from './store.ts'
import { FRAME_PRESETS } from './tools/frame-presets.ts'
import type { FileDoc } from '../doc/file.ts'
import type { Selection } from './selection.ts'
import { DesignPanel } from './DesignPanel.tsx'
import { LocalStylesPanel } from './LocalStylesPanel.tsx'
import { useSelection } from './use-doc.ts'
import { HistoryPanel, type VersionApi } from './HistoryPanel.tsx'
import { ExportSection } from '../output/ExportSection.tsx'
import { PrototypePanel } from '../output/prototype/PrototypePanel.tsx'
import type { ImageUrls } from '../output/export/run.ts'
import { AssistantPanel } from '../ai/AssistantPanel.tsx'
import { InspectPanel } from '../output/inspect/InspectPanel.tsx'
import { assistantApi as defaultAssistantApi, type AssistantApi } from '../ai/assistant.ts'
import { useEffect, useState } from 'react'

const tabs: { id: RightTab; label: string }[] = [
  { id: 'design', label: 'Design' },
  { id: 'prototype', label: 'Prototype' },
  { id: 'inspect', label: 'Inspect' },
  { id: 'history', label: 'History' },
  { id: 'assistant', label: 'AI' },
]

export interface RightPanelProps {
  file: FileDoc | null
  selection: Selection
  /** Id of a file stored on the server; enables the history tab. */
  serverFileId?: string
  readOnly?: boolean
  versionApi?: VersionApi
  /** Where images of the file load from, for export. */
  images?: ImageUrls
  assistantApi?: AssistantApi
}

/** Whether the server has the assistant turned on; asked once per file. */
function useAssistantEnabled(api: AssistantApi, fileId: string | undefined): boolean {
  const [enabled, setEnabled] = useState(false)
  useEffect(() => {
    if (!fileId) return
    let cancelled = false
    api.info().then(
      (info) => !cancelled && setEnabled(info.enabled),
      () => !cancelled && setEnabled(false),
    )
    return () => {
      cancelled = true
    }
  }, [api, fileId])
  return enabled && !!fileId
}

// Design, prototype, inspect and history tabs. The design tab shows the
// selection's properties (E-09); history lists versions of a server file (D-07);
// inspect shows CSS, colours, text styles and assets (O-05); the AI tab
// chats with the assistant about a server file (O-06).
export function RightPanel({ file, selection, serverFileId, readOnly, versionApi, images, assistantApi = defaultAssistantApi }: RightPanelProps) {
  const { store, actions } = useEditor()
  const selected = useSelection(selection)
  const tab = useEditorState(store, (s) => s.rightTab)
  const tool = useEditorState(store, (s) => s.tool)
  const assistant = useAssistantEnabled(assistantApi, serverFileId)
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
  const wide = tab === 'assistant' && assistant
  return (
    <aside aria-label="Properties" className={`flex ${wide ? 'w-80' : 'w-64'} shrink-0 flex-col border-l border-slate-200 bg-white text-sm`}>
      <div role="tablist" className="flex border-b border-slate-200 px-1">
        {tabs.filter((t) => (t.id !== 'history' || serverFileId) && (t.id !== 'assistant' || assistant)).map((t) => (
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
        {tab === 'assistant' && assistant && serverFileId ? (
          <AssistantPanel fileId={serverFileId} selection={selected} pageId={file?.pages()[0]?.id} api={assistantApi} />
        ) : tab === 'inspect' && file ? (
          <InspectPanel file={file} ids={selected} pageId={file.pages()[0]?.id} images={images} />
        ) : tab === 'history' && file && serverFileId ? (
          <HistoryPanel file={file} fileId={serverFileId} readOnly={readOnly} api={versionApi} />
        ) : tab === 'prototype' && file && file.pages()[0] ? (
          <PrototypePanel file={file} ids={selected} pageId={file.pages()[0].id} readOnly={readOnly} />
        ) : tab === 'design' && file && selected.length > 0 ? (
          <DesignPanel file={file} ids={selected} />
        ) : tab === 'design' && file ? (
          <LocalStylesPanel file={file} />
        ) : (
          <p className="p-3">Select a layer to see its properties</p>
        )}
        {tab === 'design' && file && <ExportSection file={file} ids={selected} pageId={file.pages()[0]?.id} images={images} readOnly={readOnly} />}
      </div>
    </aside>
  )
}
