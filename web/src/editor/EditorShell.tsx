import { useEffect, useState } from 'react'
import type { FileDoc } from '../doc/file.ts'
import { FileAssets, LocalAssetStore, ServerAssetStore } from './assets.ts'
import { CanvasHost } from './CanvasHost.tsx'
import { EditorProvider } from './context.tsx'
import { EditorCanvas } from './EditorCanvas.tsx'
import { useEditor, useShortcuts } from './hooks.ts'
import { LeftPanel } from './LeftPanel.tsx'
import { isServerFile, openEditorFile, type FileOpener } from './open-file.ts'
import { RightPanel } from './RightPanel.tsx'
import { Selection } from './selection.ts'
import { useEditorState } from './store.ts'
import { Toolbar } from './Toolbar.tsx'
import { tools } from './toolbar.ts'

export interface EditorShellProps {
  fileId: string
  /** Loads the file; defaults to local storage until the files API exists. */
  openFile?: FileOpener
  /** Force macOS or other key handling; detected from the browser by default. */
  mac?: boolean
}

export function EditorShell({ fileId, openFile = openEditorFile, mac }: EditorShellProps) {
  return (
    <EditorProvider mac={mac}>
      <Layout fileId={fileId} openFile={openFile} />
    </EditorProvider>
  )
}

type Loaded = { status: 'loading' } | { status: 'ready'; file: FileDoc } | { status: 'error'; message: string }

function useOpenFile(fileId: string, openFile: FileOpener): Loaded {
  const [loaded, setLoaded] = useState<Loaded>({ status: 'loading' })
  useEffect(() => {
    let cancelled = false
    let close: (() => void) | undefined
    openFile(fileId).then(
      (opened) => {
        if (cancelled) return opened.close()
        close = opened.close
        setLoaded({ status: 'ready', file: opened.file })
      },
      (err: unknown) => {
        if (!cancelled) setLoaded({ status: 'error', message: err instanceof Error ? err.message : String(err) })
      },
    )
    return () => {
      cancelled = true
      close?.()
    }
  }, [fileId, openFile])
  return loaded
}

function Layout({ fileId, openFile }: { fileId: string; openFile: FileOpener }) {
  const { store } = useEditor()
  const showUI = useEditorState(store, (s) => s.showUI)
  const loaded = useOpenFile(fileId, openFile)
  const [selection] = useState(() => new Selection())
  // Images stay in this browser and go to the server's asset storage when the file is there.
  const [assets] = useState(() => new FileAssets(new LocalAssetStore(), isServerFile(fileId) ? new ServerAssetStore(fileId) : null))

  useShortcuts([
    ...tools.flatMap((tool) =>
      tool.keys
        ? [{ id: `tool.${tool.id}`, keys: tool.keys, description: `${tool.label} tool`, run: () => store.set({ tool: tool.id }) }]
        : [],
    ),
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
        {showUI && <LeftPanel file={loaded.status === 'ready' ? loaded.file : null} selection={selection} />}
        {loaded.status === 'ready' ? (
          <EditorCanvas file={loaded.file} selection={selection} assets={assets} />
        ) : (
          <div className="relative flex min-w-0 flex-1">
            <CanvasHost />
            <p role="status" className="absolute inset-0 flex items-center justify-center text-sm text-slate-500">
              {loaded.status === 'loading' ? 'Opening file…' : `Could not open the file: ${loaded.message}`}
            </p>
          </div>
        )}
        {showUI && <RightPanel file={loaded.status === 'ready' ? loaded.file : null} selection={selection} images={assets} />}
      </div>
    </div>
  )
}
