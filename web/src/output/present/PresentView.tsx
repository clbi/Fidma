import { Link, useNavigate } from '@tanstack/react-router'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { FontLoader } from '../../canvas/fonts.ts'
import { ImageCache } from '../../canvas/images.ts'
import type { Scene } from '../../canvas/scene.ts'
import type { FileDoc } from '../../doc/file.ts'
import type { NodeId, PageNode } from '../../doc/schema.ts'
import { FileAssets, LocalAssetStore, ServerAssetStore } from '../../editor/assets.ts'
import { isServerFile, openEditorFile, type FileOpener } from '../../editor/open-file.ts'
import { bindScene } from '../../editor/scene-binding.ts'
import { useApi } from '../../files/api.ts'
import { PrototypePlayer } from '../prototype/player.ts'
import { Presenter } from './presenter.ts'
import { presentShareUrl } from './share.ts'

interface Opened {
  file: FileDoc
  scene: Scene
  player: PrototypePlayer | null
  close: () => void
}

function useOpened(fileId: string, openFile: FileOpener, startId: NodeId | undefined) {
  const [state, setState] = useState<{ status: 'loading' } | { status: 'error'; message: string } | ({ status: 'ready' } & Opened)>({ status: 'loading' })
  useEffect(() => {
    let cancelled = false
    let cleanup: (() => void) | null = null
    openFile(fileId).then(
      ({ file, close }) => {
        const binding = bindScene(file)
        const pageId = file.pages()[0]?.id
        let player: PrototypePlayer | null = null
        try {
          if (pageId) player = new PrototypePlayer(binding.scene, pageId, startId)
        } catch {
          player = null
        }
        cleanup = () => {
          binding.dispose()
          close()
        }
        if (cancelled) cleanup()
        else setState({ status: 'ready', file, scene: binding.scene, player, close: cleanup })
      },
      (err: unknown) => !cancelled && setState({ status: 'error', message: err instanceof Error ? err.message : String(err) }),
    )
    return () => {
      cancelled = true
      cleanup?.()
    }
  }, [fileId, openFile, startId])
  return state
}

function usePlayerView(player: PrototypePlayer) {
  return useSyncExternalStore(
    (cb) => player.subscribe(cb),
    () => player.view,
  )
}

function ShareButton({ fileId, frameId }: { fileId: string; frameId: NodeId }) {
  const client = useApi()
  const [link, setLink] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const create = async () => {
    setError(null)
    const res = await client.POST('/files/{fileId}/share-links', { params: { path: { fileId } }, body: { role: 'viewer', expiresInHours: 24 } })
    if (!res.data?.url) {
      setError(res.response.status === 403 ? 'Only editors can share this file' : 'Could not make a link')
      return
    }
    setLink(presentShareUrl(res.data.url, frameId))
  }
  return (
    <div className="relative shrink-0">
      <button type="button" className="rounded bg-sky-600 px-3 py-1 text-xs font-medium text-white hover:bg-sky-500" onClick={() => void create()}>
        Share prototype
      </button>
      {(link || error) && (
        <div role="dialog" aria-label="Share prototype" className="fixed right-2 top-12 z-10 w-80 max-w-[calc(100vw-1rem)] rounded-md bg-white p-3 text-xs text-slate-700 shadow-lg">
          {error ? (
            <p role="alert" className="text-red-600">
              {error}
            </p>
          ) : (
            <>
              <p className="mb-2">Anyone signed in with this link can view the prototype for the next 24 hours.</p>
              <div className="flex gap-1">
                <input aria-label="Share link" readOnly value={link ?? ''} className="min-w-0 flex-1 rounded border border-slate-200 px-2 py-1" onFocus={(e) => e.target.select()} />
                <button
                  type="button"
                  className="rounded border border-slate-300 px-2"
                  onClick={() => {
                    void navigator.clipboard?.writeText(link ?? '').then(() => setCopied(true))
                  }}
                >
                  {copied ? 'Copied' : 'Copy'}
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  )
}

/** How far a finger may move and still tap, and how far it must move sideways to change screens, in CSS pixels. */
const TAP_SLOP = 10
const SWIPE_DISTANCE = 60

function Player({ fileId, file, scene, player }: { fileId: string; file: FileDoc; scene: Scene; player: PrototypePlayer }) {
  const host = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const presenterRef = useRef<Presenter | null>(null)
  const swipe = useRef<{ id: number; x: number; y: number; lastY: number } | null>(null)
  const view = usePlayerView(player)
  const navigate = useNavigate()
  const [assets] = useState(() => new FileAssets(new LocalAssetStore(), isServerFile(fileId) ? new ServerAssetStore(fileId) : null))
  const screens = player.screens()
  const page = file.node(player.pageId) as PageNode | null
  const flows = (page?.flows ?? []).filter((f) => player.isScreen(f.startNodeId))

  useEffect(() => {
    const canvas = canvasRef.current
    const el = host.current
    if (!canvas || !el) return
    let presenter: Presenter
    try {
      const images = new ImageCache((hash) => assets.url(hash), () => presenter?.refresh())
      const fonts = new FontLoader(() => presenter?.refresh())
      presenter = new Presenter(canvas, scene, player, { images, fonts })
    } catch {
      return // No Canvas 2D (tests).
    }
    presenterRef.current = presenter
    const fit = () => presenter.resize(el.clientWidth, el.clientHeight, window.devicePixelRatio || 1)
    fit()
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(fit) : null
    observer?.observe(el)
    return () => {
      observer?.disconnect()
      presenter.dispose()
      presenterRef.current = null
    }
  }, [scene, player, assets])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement | null)?.closest('input, select, textarea')) return
      const list = player.screens()
      const i = list.indexOf(player.view.frameId)
      switch (e.key) {
        case 'ArrowLeft':
        case 'Backspace':
          player.back()
          break
        case 'ArrowRight':
          if (i >= 0 && i < list.length - 1) player.goTo(list[i + 1])
          break
        case 'r':
        case 'R':
          player.restart()
          break
        case 'h':
        case 'H':
          presenterRef.current?.flashHotspots()
          break
        case 'Escape':
          if (document.fullscreenElement) void document.exitFullscreen()
          else void navigate({ to: '/file/$fileId', params: { fileId } })
          break
        default:
          return
      }
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [player, navigate, fileId])

  const point = (e: React.PointerEvent | React.WheelEvent) => {
    const r = canvasRef.current!.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }
  const current = scene.get(view.frameId)

  return (
    <div className="flex h-dvh flex-col bg-[#1e1e1e] text-slate-200">
      <header className="flex h-11 shrink-0 items-center gap-1 overflow-x-auto border-b border-black/40 px-2 text-xs sm:gap-2 sm:px-3">
        <Link to="/file/$fileId" params={{ fileId }} className="shrink-0 rounded px-2 py-1 hover:bg-white/10">
          ← Editor
        </Link>
        {flows.length > 1 && (
          <select aria-label="Flow" className="max-w-32 shrink-0 rounded bg-white/10 px-2 py-1" value="" onChange={(e) => player.restart(e.target.value)}>
            <option value="" disabled>
              Flows
            </option>
            {flows.map((f) => (
              <option key={f.id} value={f.startNodeId}>
                {f.name}
              </option>
            ))}
          </select>
        )}
        <select aria-label="Screen" className="max-w-32 shrink-0 rounded bg-white/10 px-2 py-1 sm:max-w-none" value={view.frameId} onChange={(e) => player.goTo(e.target.value)}>
          {screens.map((id) => (
            <option key={id} value={id}>
              {scene.get(id)?.name || 'Frame'}
            </option>
          ))}
        </select>
        <div className="min-w-0 flex-1 truncate text-center text-slate-400 max-sm:invisible">{current?.name}</div>
        <button type="button" title="Back (←)" className="shrink-0 rounded px-2 py-1 hover:bg-white/10 disabled:opacity-40" disabled={!player.canGoBack && view.overlays.length === 0} onClick={() => player.back()}>
          Back
        </button>
        <button type="button" title="Restart (R)" className="shrink-0 rounded px-2 py-1 hover:bg-white/10" onClick={() => player.restart()}>
          Restart
        </button>
        <button type="button" title="Show hotspots (H)" className="shrink-0 rounded px-2 py-1 hover:bg-white/10" onClick={() => presenterRef.current?.flashHotspots()}>
          Hotspots
        </button>
        <button
          type="button"
          title="Full screen"
          className="shrink-0 rounded px-2 py-1 hover:bg-white/10"
          onClick={() => void (document.fullscreenElement ? document.exitFullscreen() : host.current?.requestFullscreen?.())}
        >
          Full screen
        </button>
        {isServerFile(fileId) && <ShareButton fileId={fileId} frameId={view.frameId} />}
      </header>
      <div ref={host} className="relative min-h-0 flex-1 bg-[#1e1e1e]">
        <canvas
          ref={canvasRef}
          data-testid="present-canvas"
          className="absolute inset-0 h-full w-full touch-none"
          onPointerDown={(e) => {
            const p = point(e)
            // A finger taps, swipes between screens or scrolls; see onPointerUp.
            if (e.pointerType === 'touch') {
              swipe.current = { id: e.pointerId, x: e.clientX, y: e.clientY, lastY: e.clientY }
              return
            }
            presenterRef.current?.click(p.x, p.y)
          }}
          onPointerMove={(e) => {
            const s = swipe.current
            if (s && s.id === e.pointerId) {
              // Vertical drags scroll frames that scroll.
              if (Math.abs(e.clientY - s.y) > Math.abs(e.clientX - s.x)) presenterRef.current?.scroll(s.lastY - e.clientY)
              s.lastY = e.clientY
              return
            }
            const p = point(e)
            presenterRef.current?.move(p.x, p.y)
          }}
          onPointerUp={(e) => {
            const s = swipe.current
            if (!s || s.id !== e.pointerId) return
            swipe.current = null
            const dx = e.clientX - s.x
            const dy = e.clientY - s.y
            if (Math.hypot(dx, dy) < TAP_SLOP) {
              const p = point(e)
              presenterRef.current?.click(p.x, p.y)
            } else if (Math.abs(dx) > SWIPE_DISTANCE && Math.abs(dx) > Math.abs(dy) * 2) {
              const list = player.screens()
              const i = list.indexOf(player.view.frameId)
              if (dx > 0) player.back()
              else if (i >= 0 && i < list.length - 1) player.goTo(list[i + 1])
            }
          }}
          onPointerCancel={() => (swipe.current = null)}
          onWheel={(e) => presenterRef.current?.scroll(e.deltaY)}
        />
      </div>
    </div>
  )
}

/**
 * Present mode (O-04): the file's first page played as a prototype, full
 * window (or full screen), starting at a flow, the frame in the address, or
 * the top frame.
 */
export function PresentView({ fileId, startId, openFile = openEditorFile }: { fileId: string; startId?: NodeId; openFile?: FileOpener }) {
  const opened = useOpened(fileId, openFile, startId)
  if (opened.status !== 'ready' || !opened.player) {
    const message =
      opened.status === 'loading' ? 'Opening prototype…' : opened.status === 'error' ? `Could not open the file: ${opened.message}` : 'This page has no frames to present.'
    return (
      <main className="flex h-dvh flex-col items-center justify-center gap-3 bg-[#1e1e1e] text-sm text-slate-300">
        <p role="status">{message}</p>
        <Link to="/file/$fileId" params={{ fileId }} className="text-sky-400 hover:underline">
          Back to the editor
        </Link>
      </main>
    )
  }
  return <Player fileId={fileId} file={opened.file} scene={opened.scene} player={opened.player} />
}
