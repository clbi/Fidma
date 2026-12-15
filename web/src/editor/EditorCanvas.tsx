import { useCallback } from 'react'
import { CanvasEngine, SpatialIndex, unionRects, type Viewport } from '../canvas'
import type { FileDoc } from '../doc/file.ts'
import type { NodeId } from '../doc/schema.ts'
import { CanvasHost } from './CanvasHost.tsx'
import { useEditor } from './hooks.ts'
import { drawSelectionOverlay } from './overlay.ts'
import { bindScene } from './scene-binding.ts'
import type { Selection } from './selection.ts'
import type { Shortcut } from './shortcuts.ts'
import { SelectTool, writePatches, type ToolPointer } from './tools/select.ts'
import { isMac } from './shortcuts.ts'
import { cursorFor } from './cursors.ts'
import { moveNodes, topLevel } from './transform.ts'

export interface EditorCanvasProps {
  file: FileDoc
  selection: Selection
}

/** Live objects of the open canvas, shared with the keyboard shortcuts. */
interface Live {
  tool: SelectTool
  engine: CanvasEngine
  pageId: NodeId
}

/**
 * The canvas of the open file: renders the first page, and routes pointer
 * input to the active tool. Only the move and hand tools act yet; the shape
 * and text tools come with E-04 and E-05.
 */
export function EditorCanvas({ file, selection }: EditorCanvasProps) {
  const { store, shortcuts } = useEditor()

  const mount = useCallback(
    (host: HTMLDivElement) => {
      const pageId = file.pages()[0]?.id
      if (!pageId) return
      const sceneCanvas = document.createElement('canvas')
      const overlay = document.createElement('canvas')
      for (const c of [sceneCanvas, overlay]) {
        c.style.position = 'absolute'
        c.style.inset = '0'
        c.style.width = '100%'
        c.style.height = '100%'
      }
      overlay.style.pointerEvents = 'none'
      overlay.dataset.testid = 'selection-overlay'
      host.append(sceneCanvas, overlay)

      const binding = bindScene(file)
      const { scene } = binding
      const index = new SpatialIndex(scene)
      let engine: CanvasEngine
      let tool: SelectTool | null = null
      let panning = false
      try {
        engine = new CanvasEngine(sceneCanvas, {
          scene,
          pageId,
          overlay,
          cull: (rect, page) => index.cull(rect, page),
          drawOverlay: (ctx, viewport: Viewport) => {
            if (!tool) return
            // Rulers are drawn after this, so the highlight is current.
            engine.rulerHighlight = unionRects(topLevel(scene, selection.list).map((id) => scene.worldBounds(id))) ?? undefined
            drawSelectionOverlay(ctx, viewport, {
              scene,
              selection: selection.list,
              hover: tool.hover,
              marquee: tool.marquee,
              hideHandles: tool.transforming,
            })
          },
          input: { onPanningChange: (p) => {
            panning = p
            updateCursor()
          } },
        })
      } catch {
        // No Canvas 2D (e.g. jsdom in tests): leave the host empty.
        sceneCanvas.remove()
        overlay.remove()
        index.dispose()
        binding.dispose()
        return
      }

      tool = new SelectTool({
        file,
        scene,
        index,
        selection,
        pageId: () => engine.pageId,
        zoom: () => engine.viewport.zoom,
        invalidate: () => engine.invalidate(),
      })
      const activeTool = tool
      const live: Live = { tool: activeTool, engine, pageId }
      const removeShortcuts = selectionShortcuts(file, selection, live).map((sc) => shortcuts.register(sc))

      const updateCursor = () => {
        const name = store.get().tool
        host.style.cursor = panning || name === 'hand' ? 'grab' : name === 'move' ? cursorFor(activeTool.activeHandle, scene, selection.list) : 'crosshair'
      }

      const mac = isMac()
      const pointer = (e: PointerEvent): ToolPointer => {
        const r = host.getBoundingClientRect()
        const screen = { x: e.clientX - r.left, y: e.clientY - r.top }
        return {
          screen,
          world: engine.viewport.screenToWorld(screen),
          shift: e.shiftKey,
          alt: e.altKey,
          mod: mac ? e.metaKey : e.ctrlKey,
          clicks: e.detail,
        }
      }

      let handDrag: { x: number; y: number } | null = null
      let captured: number | null = null
      const onDown = (e: PointerEvent) => {
        if (e.button !== 0) return
        host.setPointerCapture?.(e.pointerId)
        captured = e.pointerId
        if (store.get().tool === 'hand') {
          handDrag = { x: e.clientX, y: e.clientY }
          return
        }
        if (store.get().tool !== 'move') return
        activeTool.down(pointer(e))
        updateCursor()
      }
      const onMove = (e: PointerEvent) => {
        if (handDrag) {
          engine.viewport.panBy(e.clientX - handDrag.x, e.clientY - handDrag.y)
          handDrag = { x: e.clientX, y: e.clientY }
          return
        }
        if (store.get().tool !== 'move') return
        activeTool.move(pointer(e))
        updateCursor()
      }
      const onUp = (e: PointerEvent) => {
        if (captured === e.pointerId) {
          host.releasePointerCapture?.(e.pointerId)
          captured = null
        }
        if (handDrag) {
          handDrag = null
          return
        }
        if (store.get().tool !== 'move') return
        activeTool.up(pointer(e))
        updateCursor()
      }
      const onCancel = () => {
        handDrag = null
        activeTool.cancel()
      }
      const onLeave = () => activeTool.leave()
      host.addEventListener('pointerdown', onDown)
      host.addEventListener('pointermove', onMove)
      host.addEventListener('pointerup', onUp)
      host.addEventListener('pointercancel', onCancel)
      host.addEventListener('pointerleave', onLeave)

      const unsubscribeSelection = selection.subscribe(() => {
        engine.invalidate()
      })
      // Drop selected nodes that a peer or undo removed.
      const unsubscribeFile = file.onChange((change) => {
        if (change.removed.size > 0) selection.retain((id) => scene.has(id))
      })
      const unsubscribeStore = store.subscribe(updateCursor)
      updateCursor()

      return () => {
        removeShortcuts.forEach((remove) => remove())
        host.removeEventListener('pointerdown', onDown)
        host.removeEventListener('pointermove', onMove)
        host.removeEventListener('pointerup', onUp)
        host.removeEventListener('pointercancel', onCancel)
        host.removeEventListener('pointerleave', onLeave)
        unsubscribeSelection()
        unsubscribeFile()
        unsubscribeStore()
        engine.dispose()
        index.dispose()
        binding.dispose()
        sceneCanvas.remove()
        overlay.remove()
      }
    },
    [file, selection, store, shortcuts],
  )


  return <CanvasHost mount={mount} />
}

function selectionShortcuts(file: FileDoc, selection: Selection, l: Live): Shortcut[] {
  const nudge = (dx: number, dy: number) => () => {
    if (selection.size === 0) return
    const patches = moveNodes(l.engine.scene, selection.list.filter((id) => !l.engine.scene.isLocked(id)), { x: dx, y: dy })
    writePatches(file, patches)
  }
  const arrows: Array<[string, number, number]> = [
    ['ArrowLeft', -1, 0],
    ['ArrowRight', 1, 0],
    ['ArrowUp', 0, -1],
    ['ArrowDown', 0, 1],
  ]
  const remove = () => {
    if (selection.size === 0) return
    const ids = [...selection.list]
    selection.clear()
    file.transact(() => {
      for (const id of ids) if (file.has(id)) file.remove(id)
    })
  }
  return [
    ...arrows.flatMap(([key, dx, dy]): Shortcut[] => [
      { id: `selection.nudge-${key}`, keys: key, description: 'Nudge selection by 1', run: nudge(dx, dy) },
      { id: `selection.nudge-${key}-10`, keys: `Shift+${key}`, description: 'Nudge selection by 10', run: nudge(dx * 10, dy * 10) },
    ]),
    { id: 'selection.delete', keys: 'Delete', description: 'Delete selection', run: remove },
    { id: 'selection.backspace', keys: 'Backspace', description: 'Delete selection', run: remove },
    {
      id: 'selection.all',
      keys: 'Mod+A',
      description: 'Select all',
      run: () => {
        selection.set(l.engine.scene.childrenOf(l.engine.pageId).filter((id) => !l.engine.scene.isLocked(id)))
      },
    },
    {
      id: 'selection.escape',
      keys: 'Escape',
      description: 'Select parent, or clear the selection',
      run: () => {
        if (l.tool.gesture !== 'idle') {
          l.tool.cancel()
          return
        }
        const scene = l.engine.scene
        const parents = new Set(selection.list.map((id) => scene.parentOf(id)))
        const [parent] = parents
        if (parents.size === 1 && parent && parent !== l.engine.pageId) selection.set([parent])
        else selection.clear()
      },
    },
  ]
}
