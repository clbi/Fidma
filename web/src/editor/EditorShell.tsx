import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { FileDoc } from '../doc/file.ts'
import { installSystems } from '../doc/systems/index.ts'
import type { RoomClient, RoomState } from '../doc/room.ts'
import type { Presence } from './presence.ts'
import { anchorAt, pinPoint } from '../comments/anchor.ts'
import { serverComments, type CommentApi } from '../comments/api.ts'
import { CommentLayer } from '../comments/CommentLayer.tsx'
import { CommentsPanel } from '../comments/CommentsPanel.tsx'
import { CommentsStore } from '../comments/store.ts'
import { type CanvasHandle } from './EditorCanvas.tsx'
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
import { useThumbnails } from '../output/use-thumbnails.ts'
import { useNarrow } from '../ui/media.ts'
import { MobileBar, PanelSlot, type MobileDrawer } from './MobileBar.tsx'

export interface EditorShellProps {
  fileId: string
  /** Loads the file; defaults to the server's room, or local storage for a local file. */
  openFile?: FileOpener
  /** Force macOS or other key handling; detected from the browser by default. */
  mac?: boolean
  /** Comment calls; defaults to the server. */
  comments?: CommentApi
  /** A comment thread to open, from a notification link. */
  openComment?: string
}

export function EditorShell({ fileId, openFile = openEditorFile, mac, comments = serverComments, openComment }: EditorShellProps) {
  return (
    <EditorProvider mac={mac}>
      <Layout fileId={fileId} openFile={openFile} commentApi={comments} openComment={openComment} />
    </EditorProvider>
  )
}

type Loaded =
  | { status: 'loading' }
  | { status: 'ready'; file: FileDoc; room?: RoomClient; presence?: Presence }
  | { status: 'error'; message: string }

function useOpenFile(fileId: string, openFile: FileOpener): Loaded {
  const [loaded, setLoaded] = useState<Loaded>({ status: 'loading' })
  useEffect(() => {
    let cancelled = false
    let close: (() => void) | undefined
    openFile(fileId).then(
      (opened) => {
        if (cancelled) return opened.close()
        close = opened.close
        installSystems(opened.file)
        setLoaded({ status: 'ready', file: opened.file, room: opened.room, presence: opened.presence })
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

const noRoom = (): RoomState | null => null

/** The room's state, or null for a file that lives only in this browser. */
function useRoomState(room: RoomClient | undefined): RoomState | null {
  return useSyncExternalStore(
    room ? (listener) => room.onState(listener) : () => () => {},
    room ? () => room.current : noRoom,
  )
}

function Layout({
  fileId,
  openFile,
  commentApi,
  openComment,
}: {
  fileId: string
  openFile: FileOpener
  commentApi: CommentApi
  openComment?: string
}) {
  const { store } = useEditor()
  const showUI = useEditorState(store, (s) => s.showUI)
  const loaded = useOpenFile(fileId, openFile)
  const presence = loaded.status === 'ready' ? loaded.presence : undefined
  const [selection] = useState(() => new Selection())
  const room = loaded.status === 'ready' ? loaded.room : undefined
  const roomState = useRoomState(room)
  const readOnly = roomState?.readOnly ?? false
  useEffect(() => {
    if (store.get().readOnly !== readOnly) store.set({ readOnly })
  }, [store, readOnly])
  const tool = useEditorState(store, (s) => s.tool)
  const [canvas, setCanvas] = useState<CanvasHandle | null>(null)
  // Comments (K-02) belong to files on the server.
  const comments = useMemo(() => (room ? new CommentsStore(commentApi, fileId, presence ?? null) : null), [room, commentApi, fileId, presence])
  useEffect(() => {
    if (!comments) return
    comments.start()
    return () => comments.stop()
  }, [comments])
  const onCommentAt = (world: { x: number; y: number }, nodeId: string | null, pageId: string) => {
    if (!comments || !canvas) return
    // A click away from an open thread or draft closes it first.
    if (comments.current.open || comments.current.draft) {
      comments.openThread(null)
      return
    }
    comments.place(anchorAt(canvas.engine.scene, pageId, world, nodeId))
  }
  const showThread = (thread: { id: string; anchor: Parameters<typeof pinPoint>[1] }) => {
    comments?.openThread(thread.id)
    if (canvas && thread.anchor.pageId === canvas.engine.pageId) canvas.engine.viewport.centerOn(pinPoint(canvas.engine.scene, thread.anchor))
  }
  const commentMode = tool === 'comment' && comments !== null
  // Phones: the panels are closed and open over the canvas from the bar at the bottom.
  const narrow = useNarrow()
  const [drawer, setDrawer] = useState<MobileDrawer>(null)
  const showLeft = showUI && (!narrow || drawer === 'left')
  const showRight = showUI && (!narrow || drawer === 'right')
  // A thread named in the link opens once comments and the canvas are there.
  useEffect(() => {
    if (!openComment || !comments || !canvas) return
    let done = false
    const tryOpen = () => {
      const thread = comments.current.threads.find((t) => t.id === openComment)
      if (done || !thread) return
      done = true
      store.set({ tool: 'comment' })
      comments.setFilter(thread.resolvedAt ? 'all' : comments.current.filter)
      comments.openThread(thread.id)
      if (thread.anchor.pageId === canvas.engine.pageId) canvas.engine.viewport.centerOn(pinPoint(canvas.engine.scene, thread.anchor))
    }
    tryOpen()
    const stop = comments.subscribe(tryOpen)
    return stop
  }, [openComment, comments, canvas, store])
  // Images stay in this browser and go to the server's asset storage when the file is there.
  const [assets] = useState(() => new FileAssets(new LocalAssetStore(), isServerFile(fileId) ? new ServerAssetStore(fileId) : null))
  // Thumbnails for the file browser come from the people who edit (O-02).
  useThumbnails(room && !readOnly && loaded.status === 'ready' ? loaded.file : null, room && !readOnly ? fileId : null, assets)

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
    <div className="flex h-dvh flex-col overflow-hidden bg-slate-100 text-slate-900">
      {showUI && <Toolbar fileName={fileId} fileId={fileId} sync={roomState} presence={presence} compact={narrow} />}
      <div className="relative flex min-h-0 flex-1">
        {showLeft && (
          <PanelSlot narrow={narrow} side="left">
            <LeftPanel
              file={loaded.status === 'ready' ? loaded.file : null}
              selection={selection}
              serverFileId={room ? fileId : undefined}
              readOnly={readOnly}
            />
          </PanelSlot>
        )}
        {loaded.status === 'ready' ? (
          <div className="relative flex min-w-0 flex-1">
            <EditorCanvas
              file={loaded.file}
              selection={selection}
              fileId={fileId}
              assets={assets}
              presence={presence}
              onCanvas={setCanvas}
              onCommentAt={onCommentAt}
            />
            {comments && <CommentLayer store={comments} canvas={canvas} active={commentMode} me={presence?.snapshot.you?.userId ?? null} />}
          </div>
        ) : (
          <div className="relative flex min-w-0 flex-1">
            <CanvasHost />
            <p role="status" className="absolute inset-0 flex items-center justify-center text-sm text-slate-500">
              {loaded.status === 'loading' ? 'Opening file…' : `Could not open the file: ${loaded.message}`}
            </p>
          </div>
        )}
        {showRight && commentMode && comments && (
          <PanelSlot narrow={narrow} side="right">
            <CommentsPanel
              store={comments}
              onShow={(thread) => {
                showThread(thread)
                if (narrow) setDrawer(null)
              }}
            />
          </PanelSlot>
        )}
        {showRight && !commentMode && (
          <PanelSlot narrow={narrow} side="right">
            <RightPanel
              file={loaded.status === 'ready' ? loaded.file : null}
              selection={selection}
              serverFileId={room ? fileId : undefined}
              readOnly={readOnly}
              images={assets}
            />
          </PanelSlot>
        )}
      </div>
      {showUI && narrow && <MobileBar drawer={drawer} onDrawer={setDrawer} readOnly={readOnly} rightLabel={commentMode ? 'Comments' : 'Design'} />}
    </div>
  )
}
