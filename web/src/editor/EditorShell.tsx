import { CanvasHost, type CanvasHostProps } from './CanvasHost.tsx'
import { EditorProvider } from './context.tsx'
import { useEditor, useShortcuts } from './hooks.ts'
import { LeftPanel } from './LeftPanel.tsx'
import { RightPanel } from './RightPanel.tsx'
import { Toolbar } from './Toolbar.tsx'
import { useEditorState } from './store.ts'
import { tools } from './toolbar.ts'

export interface EditorShellProps {
  fileId: string
  /** Passed to the canvas host; the renderer attaches here. */
  canvas?: CanvasHostProps
  /** Force macOS or other key handling; detected from the browser by default. */
  mac?: boolean
}

export function EditorShell({ fileId, canvas, mac }: EditorShellProps) {
  return (
    <EditorProvider mac={mac}>
      <Layout fileId={fileId} canvas={canvas} />
    </EditorProvider>
  )
}

function Layout({ fileId, canvas }: Pick<EditorShellProps, 'fileId' | 'canvas'>) {
  const { store } = useEditor()
  const showUI = useEditorState(store, (s) => s.showUI)

  useShortcuts([
    ...tools.map((tool) => ({
      id: `tool.${tool.id}`,
      keys: tool.keys,
      description: `${tool.label} tool`,
      run: () => store.set({ tool: tool.id }),
    })),
    {
      id: 'view.toggle-ui',
      keys: 'Mod+\\',
      description: 'Show or hide toolbar and panels',
      run: () => store.set({ showUI: !store.get().showUI }),
    },
  ])

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-slate-100 text-slate-900">
      {showUI && <Toolbar fileName={fileId} />}
      <div className="flex min-h-0 flex-1">
        {showUI && <LeftPanel />}
        <CanvasHost {...canvas} />
        {showUI && <RightPanel />}
      </div>
    </div>
  )
}
