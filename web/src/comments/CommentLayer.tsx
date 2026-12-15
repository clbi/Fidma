import { useEffect, useState, useSyncExternalStore } from 'react'
import type { CanvasHandle } from '../editor/EditorCanvas.tsx'
import { pinPoint } from './anchor.ts'
import { Composer } from './Composer.tsx'
import type { CommentsStore } from './store.ts'
import { ThreadView } from './Thread.tsx'

export interface CommentLayerProps {
  store: CommentsStore
  canvas: CanvasHandle | null
  /** Pins are shown in comment mode, and for a thread opened from elsewhere. */
  active: boolean
  me: string | null
}

const POPOVER_WIDTH = 288

/** Re-renders when the view or the scene changes, at most once a frame. */
function useCanvasTick(canvas: CanvasHandle | null): void {
  const [, setTick] = useState(0)
  useEffect(() => {
    if (!canvas) return
    let frame = 0
    const bump = () => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        setTick((t) => t + 1)
      })
    }
    const stops = [canvas.engine.viewport.subscribe(bump), canvas.engine.scene.subscribe(bump)]
    return () => {
      cancelAnimationFrame(frame)
      stops.forEach((s) => s())
    }
  }, [canvas])
}

/**
 * Comment pins over the canvas (K-02), the composer of a new pin and the
 * open thread. The layer lets pointer events through except on its own
 * pins and popovers, so the canvas still pans and zooms.
 */
export function CommentLayer({ store, canvas, active, me }: CommentLayerProps) {
  const state = useSyncExternalStore(
    (cb) => store.subscribe(cb),
    () => store.current,
  )
  useCanvasTick(canvas)
  if (!canvas) return null
  const { engine } = canvas
  const viewport = engine.viewport
  const page = engine.pageId
  const canComment = store.canComment
  const canManage = state.role === 'editor' || state.role === 'owner'
  // Oldest first, so newer pins are drawn on top of older ones at the same place.
  const threads = store
    .visible()
    .filter((t) => t.anchor.pageId === page && (active || t.id === state.open))
    .sort((a, b) => (a.number ?? 0) - (b.number ?? 0))
  const screenOf = (anchor: Parameters<typeof pinPoint>[1]) => viewport.worldToScreen(pinPoint(engine.scene, anchor))
  const popoverAt = (p: { x: number; y: number }) => {
    // Narrow canvases (phones) get a popover that fits.
    const width = Math.min(POPOVER_WIDTH, Math.max(0, viewport.width - 16))
    return {
      left: Math.max(8, Math.min(p.x + 20, viewport.width - width - 8)),
      top: Math.max(8, Math.min(p.y - 12, viewport.height - 200)),
      width,
    }
  }
  const open = threads.find((t) => t.id === state.open) ?? null
  const draft = state.draft && state.draft.pageId === page ? state.draft : null

  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden" data-testid="comment-layer">
      {threads.map((t) => {
        const p = screenOf(t.anchor)
        const selected = t.id === state.open
        const author = t.comments[0]?.authorName ?? ''
        return (
          <button
            key={t.id}
            type="button"
            aria-label={`Comment ${t.number} by ${author}`}
            aria-pressed={selected}
            onClick={() => store.openThread(selected ? null : t.id)}
            className={`pointer-events-auto absolute flex h-7 min-w-7 -translate-y-full items-center justify-center rounded-full rounded-bl-none border-2 border-white px-1.5 text-xs font-semibold shadow ${
              t.resolvedAt ? 'bg-slate-400 text-white' : selected ? 'z-10 bg-sky-600 text-white' : 'bg-slate-900 text-white'
            }`}
            style={{ left: p.x, top: p.y }}
          >
            {t.number}
          </button>
        )
      })}
      {draft && (
        <>
          <span
            aria-hidden
            className="absolute h-7 w-7 -translate-y-full rounded-full rounded-bl-none border-2 border-white bg-sky-600 shadow"
            style={{ left: screenOf(draft).x, top: screenOf(draft).y }}
          />
          <div
            role="dialog"
            aria-label="New comment"
            className="pointer-events-auto absolute rounded-lg border border-slate-200 bg-white p-2 shadow-xl"
            style={popoverAt(screenOf(draft))}
          >
            <Composer
              people={state.people}
              placeholder="Add a comment"
              submitLabel="Post"
              autoFocus
              onCancel={() => store.cancelDraft()}
              onSubmit={(body, mentions) => store.create(body, mentions)}
            />
          </div>
        </>
      )}
      {open && (
        <div
          role="dialog"
          aria-label={`Comment ${open.number}`}
          className="pointer-events-auto absolute rounded-lg border border-slate-200 bg-white p-2 shadow-xl"
          style={popoverAt(screenOf(open.anchor))}
        >
          <ThreadView
            thread={open}
            store={store}
            me={me}
            canComment={canComment}
            canManage={canManage}
            onClose={() => store.openThread(null)}
          />
        </div>
      )}
      {state.error && (
        <p role="alert" className="pointer-events-auto absolute bottom-2 left-2 rounded bg-red-600 px-2 py-1 text-xs text-white">
          {state.error}
        </p>
      )}
    </div>
  )
}
