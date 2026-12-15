import { useCallback, useLayoutEffect, useRef } from 'react'
import { Canvas2DRenderer, CanvasEngine, canvasMeasurer, ImageCache, SpatialIndex, unionRects, type Rect, type Viewport } from '../canvas'
import type { FileDoc } from '../doc/file.ts'
import type { NodeId, Vec2 } from '../doc/schema.ts'
import { importImageFiles, isImageFile, pickImageFiles, type AssetStore } from './assets.ts'
import { imageName, placeImages } from './place-image.ts'
import { CanvasHost } from './CanvasHost.tsx'
import { useEditor } from './hooks.ts'
import { drawSelectionOverlay } from './overlay.ts'
import { drawConnections } from '../output/prototype/overlay.ts'
import { drawLayoutGrids } from './layout-grids.ts'
import { bindScene } from './scene-binding.ts'
import type { Selection } from './selection.ts'
import type { Shortcut } from './shortcuts.ts'
import { LineTool } from './tools/line.ts'
import { SelectTool, writePatches } from './tools/select.ts'
import { ShapeTool } from './tools/shape.ts'
import { TextTool } from './tools/text.ts'
import { TextEditor } from './text-editor.ts'
import { VectorEditor } from './vector-editor.ts'
import { PenTool } from './tools/pen.ts'
import { booleanNodes, flattenNodes } from './path-ops.ts'
import type { CanvasTool, ToolContext, ToolPointer } from './tools/types.ts'
import type { ToolId } from './toolbar.ts'
import { PRESET_GAP } from './tools/frame-presets.ts'
import { isMac } from './shortcuts.ts'
import { cursorFor } from './cursors.ts'
import { moveNodes, topLevel } from './transform.ts'
import { alignNodes, distributeNodes, setPlacement } from './properties.ts'
import { FileUndo } from '../doc/undo.ts'
import { moveLayers, toggleFlag } from './layers.ts'
import { createComponent, createInstance, detachInstance } from '../doc/systems/components.ts'
import { addAutoLayout } from '../doc/systems/layout.ts'
import { bindClipboard } from './clipboard-binding.ts'
import type { Presence } from './presence.ts'
import { drawPresence } from './presence-overlay.ts'
import { drawMeasurements } from '../output/inspect/measure.ts'

/** Longest gap between the presses of a double click. */
const DOUBLE_CLICK_MS = 400
/** How far a finger may move and still count as a tap, in CSS pixels. */
const TAP_SLOP = 10

export interface EditorCanvasProps {
  file: FileDoc
  selection: Selection
  /** Id of the open file, for copy and paste between files. */
  fileId?: string
  /** Where images are stored and loaded from (E-07). */
  assets?: AssetStore
  /** Other people in the file (K-01), for files in a room. */
  presence?: Presence
  /** Gets the live canvas once it is mounted, and null when it goes (comment pins, K-02). */
  onCanvas?: (canvas: CanvasHandle | null) => void
  /** A click with the comment tool: where, and the node under the pointer. */
  onCommentAt?: (world: Vec2, nodeId: NodeId | null, pageId: NodeId) => void
}

/** What overlays on the canvas need from it. */
export interface CanvasHandle {
  engine: CanvasEngine
  host: HTMLElement
}

/** Shortcuts that still work in a view-only file. */
const VIEW_SHORTCUTS = new Set(['selection.all', 'selection.escape'])

/** Live objects of the open canvas, shared with the keyboard shortcuts. */
interface Live {
  tool: SelectTool
  /** The tool of the gesture in progress, if any. */
  active: () => CanvasTool | null
  engine: CanvasEngine
  pageId: NodeId
}

/**
 * The canvas of the open file: renders the first page, and routes pointer
 * input to the active tool. Pen, text and comment tools come later.
 */
export function EditorCanvas({ file, selection, fileId, assets, presence, onCanvas, onCommentAt }: EditorCanvasProps) {
  // Read through refs so new callbacks do not remount the canvas.
  const callbacks = useRef({ onCanvas, onCommentAt })
  useLayoutEffect(() => {
    callbacks.current = { onCanvas, onCommentAt }
  })
  const { store, shortcuts, actions } = useEditor()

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
      let tool: CanvasTool | null = null
      let textEditor: TextEditor | null = null
      let vectorEditor: VectorEditor | null = null
      let panning = false
      // Alt shows distances to the hovered layer (O-05).
      let altHeld = false
      try {
        engine = new CanvasEngine(sceneCanvas, {
          scene,
          pageId,
          assetUrl: assets ? (hash) => assets.url(hash) : undefined,
          overlay,
          cull: (rect, page) => index.cull(rect, page),
          drawOverlay: (ctx, viewport: Viewport) => {
            drawLayoutGrids(ctx, viewport, scene, engine.pageId)
            if (presence) drawPresence(ctx, viewport, scene, engine.pageId, presence.snapshot.others)
            if (store.get().rightTab === 'prototype') drawConnections(ctx, viewport, scene, engine.pageId, selection.list)
            const shown = active ?? chosen() ?? tool
            if (!shown) return
            // Rulers are drawn after this, so the highlight is current.
            engine.rulerHighlight = unionRects(topLevel(scene, selection.list).map((id) => scene.worldBounds(id))) ?? undefined
            drawSelectionOverlay(ctx, viewport, {
              scene,
              selection: selection.list,
              hover: shown.hover,
              marquee: shown.marquee,
              hideHandles: shown.transforming || textEditor?.editing != null || vectorEditor?.editing != null,
            })
            if (store.get().rightTab === 'inspect' || altHeld) drawMeasurements(ctx, viewport, scene, selection.list, shown.hover)
            textEditor?.drawOverlay(ctx, viewport)
            vectorEditor?.drawOverlay(ctx, viewport)
            shown.drawOverlay?.(ctx, viewport)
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

      const ctx: ToolContext = {
        file,
        scene,
        index,
        selection,
        pageId: () => engine.pageId,
        zoom: () => engine.viewport.zoom,
        invalidate: () => engine.invalidate(),
        setTool: (id) => store.set({ tool: id }),
        editText: (id, at) => textEditor?.start(id, at),
        editVector: (id) => vectorEditor?.start(id),
      }
      // Undo and redo of this person's edits (D-05); a pointer gesture is one step.
      const undo = new FileUndo<NodeId[]>(file, {
        getSelection: () => [...selection.list],
        setSelection: (ids) => selection.set(ids.filter((id) => file.node(id))),
      })
      vectorEditor = new VectorEditor({ ...ctx, onChange: () => engine.invalidate() })
      const vectors = vectorEditor
      const renderer = engine.renderer
      if (renderer instanceof Canvas2DRenderer) {
        textEditor = new TextEditor({
          ...ctx,
          host,
          layout: (node) => renderer.textLayout(node),
          measurer: canvasMeasurer(),
          onChange: () => store.set({ editingText: textEditor?.editing ?? null }),
        })
      }
      const texts = textEditor
      const readOnly = () => store.get().readOnly
      // Copy, cut and paste through the system clipboard (D-06).
      const clipboard = bindClipboard(document, {
        file,
        fileId: fileId ?? null,
        selection,
        pageId: () => engine.pageId,
        visible: () => engine.viewport.visibleRect,
        readOnly,
        busy: () => texts?.editing != null || vectors.editing != null,
      })
      const select = new SelectTool(ctx)
      const canvasTools: Partial<Record<ToolId, CanvasTool>> = {
        move: select,
        frame: new ShapeTool('frame', ctx),
        rectangle: new ShapeTool('rectangle', ctx),
        ellipse: new ShapeTool('ellipse', ctx),
        polygon: new ShapeTool('polygon', ctx),
        star: new ShapeTool('star', ctx),
        line: new LineTool('line', ctx),
        arrow: new LineTool('arrow', ctx),
        text: new TextTool(ctx),
        pen: new PenTool(ctx),
      }
      const chosen = () => canvasTools[store.get().tool] ?? null
      // The tool that got the pointer down keeps the gesture, even if the tool changes meanwhile.
      let active: CanvasTool | null = null
      tool = select
      const live: Live = { tool: select, active: () => active, engine, pageId }
      const removeShortcuts = [
        ...selectionShortcuts(file, selection, live, {
          escape: () => {
            if (chosen()?.finish?.()) return true
            if (texts?.editing) {
              texts.finish()
              return true
            }
            if (vectors.editing) {
              vectors.stop()
              return true
            }
            return false
          },
          remove: () => vectors.deleteSelected(),
        }),
        {
          id: 'selection.edit',
          keys: 'Enter',
          description: 'Finish the path, or edit the selected text or vector',
          run: () => {
            if (chosen()?.finish?.()) return
            const [id] = selection.list
            if (selection.size !== 1) return
            const type = scene.get(id)?.type
            if (type === 'text') texts?.start(id, 'all')
            else if (type === 'vector') vectors.start(id)
          },
        },
        {
          id: 'edit.undo',
          keys: 'Mod+Z',
          description: 'Undo',
          run: () => {
            undo.undo()
          },
        },
        {
          id: 'edit.redo',
          keys: 'Mod+Shift+Z',
          description: 'Redo',
          run: () => {
            undo.redo()
          },
        },
        {
          id: 'edit.redo-alt',
          keys: 'Mod+Y',
          description: 'Redo',
          run: () => {
            undo.redo()
          },
        },
        {
          id: 'selection.hide',
          keys: 'Mod+Shift+H',
          description: 'Show or hide the selection',
          run: () => toggleFlag(file, selection.list, 'visible'),
        },
        {
          id: 'selection.lock',
          keys: 'Mod+Shift+L',
          description: 'Lock or unlock the selection',
          run: () => toggleFlag(file, selection.list, 'locked'),
        },
        {
          id: 'selection.flatten',
          keys: 'Mod+E',
          description: 'Flatten the selection into vectors',
          run: () => {
            const ids = flattenNodes(file, scene, selection.list)
            if (ids.length > 0) selection.set(ids)
          },
        },
        {
          id: 'edit.paste-in-place',
          keys: 'Mod+Shift+V',
          description: 'Paste in place',
          run: () => {
            clipboard.pasteInPlace()
          },
        },
      ].map((sc: Shortcut) =>
        shortcuts.register(
          VIEW_SHORTCUTS.has(sc.id) ? sc : { ...sc, when: () => !readOnly() && (sc.when?.() ?? true) },
        ),
      )
      const detachActions = actions.attach({ addFramePreset: (preset) => {
        const page = engine.pageId
        const bounds = engine.pageBounds(page)
        const center = engine.viewport.screenToWorld({ x: engine.viewport.width / 2, y: engine.viewport.height / 2 })
        const x = bounds ? bounds.maxX + PRESET_GAP : Math.round(center.x - preset.width / 2)
        const y = bounds ? bounds.minY : Math.round(center.y - preset.height / 2)
        const frame = file.addNode('frame', { parentId: page }, {
          name: preset.name, x, y, width: preset.width, height: preset.height,
        })
        selection.set([frame.id])
        engine.zoomToNodes([frame.id])
        store.set({ tool: 'move' })
      },
      textStyle: (id, patch) => texts?.applyStyle(id, patch),
      textList: (id, listType) => texts?.setListType(id, listType),
      textAlign: (id, align) => texts?.setAlign(id, align),
      flatten: () => {
        const ids = flattenNodes(file, scene, selection.list)
        if (ids.length > 0) selection.set(ids)
      },
      boolean: (op) => {
        const id = booleanNodes(file, scene, selection.list, op)
        if (id) selection.set([id])
      },
      textEditing: () => {
        const id = texts?.editing
        const range = texts?.range
        return id && range ? { id, ...range } : null
      },
      align: (a) => writePatches(file, alignNodes(scene, selection.list, a)),
      distribute: (axis) => writePatches(file, distributeNodes(scene, selection.list, axis)),
      setPlacement: (key, value, opts) => writePatches(file, setPlacement(scene, selection.list, key, value, opts)),
      moveLayers: (ids, target) => undo.group(() => moveLayers(file, scene, ids, target)),
      placeImages: () => pickAndPlace(),
      chooseImage: () => chooseImage(),
      createComponent: () => makeComponent(),
      addAutoLayout: () => autoLayout(),
      detachInstance: () => detach(),
      insertInstance: (componentId, fileId) => {
        const center = engine.viewport.screenToWorld({ x: engine.viewport.width / 2, y: engine.viewport.height / 2 })
        const main = fileId === null ? file.node(componentId) : (file.record('libraries', fileId)?.nodes.find((n) => n.id === componentId) ?? null)
        const w = main && main.type !== 'page' ? main.width : 0
        const h = main && main.type !== 'page' ? main.height : 0
        const inst = createInstance(file, componentId, engine.pageId, { x: center.x - w / 2, y: center.y - h / 2 }, fileId)
        if (inst) {
          selection.set([inst.id])
          store.set({ tool: 'move' })
        }
      },
      reveal: (ids) => {
        const shown = ids.filter((id) => scene.has(id) && scene.pageOf(id) === engine.pageId)
        if (shown.length === 0) return
        selection.set(shown)
        engine.zoomToNodes(shown)
      },
      })
      const makeComponent = () => {
        const id = createComponent(file, selection.list)
        if (id) selection.set([id])
      }
      const detach = () => {
        const ids = file.transact(() =>
          selection.list.map((id) => (file.node(id)?.type === 'instance' ? detachInstance(file, id) : id)).filter((id): id is NodeId => id !== null),
        )
        selection.set(ids)
      }
      const autoLayout = () => {
        const id = addAutoLayout(file, selection.list)
        if (id) selection.set([id])
      }
      const removeComponentShortcuts = [
        { id: 'layout.auto', keys: 'Shift+A', description: 'Add auto layout', run: autoLayout },
        { id: 'component.create', keys: 'Mod+Alt+K', description: 'Create component', run: makeComponent },
        { id: 'component.detach', keys: 'Mod+Alt+B', description: 'Detach instance', run: detach },
      ].map((sc) => shortcuts.register(sc))

      // Images (E-07): stored, shown at once from the decoded copy, then placed.
      const imageCache = renderer instanceof Canvas2DRenderer && renderer.images instanceof ImageCache ? renderer.images : null
      const importImages = async (files: readonly File[], at?: Vec2) => {
        if (!assets || files.length === 0) return
        const images = await importImageFiles(assets, files, (hash, bitmap) => imageCache?.set(hash, bitmap))
        if (images.length === 0) return
        const center = at ?? engine.viewport.screenToWorld({ x: engine.viewport.width / 2, y: engine.viewport.height / 2 })
        const ids = undo.group(() => placeImages(ctx, images.map((img) => ({ ...img, name: imageName(img.name) })), center))
        selection.set(ids)
        store.set({ tool: 'move' })
      }
      const pickAndPlace = () => {
        void pickImageFiles(true).then((files) => importImages(files))
      }
      const chooseImage = async () => {
        if (!assets) return null
        const [file] = await pickImageFiles(false)
        if (!file) return null
        const [image] = await importImageFiles(assets, [file], (hash, bitmap) => imageCache?.set(hash, bitmap))
        return image?.hash ?? null
      }
      const onPaste = (e: ClipboardEvent) => {
        const target = e.target as HTMLElement | null
        if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return
        // Layers on the clipboard were pasted already (clipboard-binding.ts).
        if (e.defaultPrevented || readOnly()) return
        const files = [...(e.clipboardData?.files ?? [])].filter(isImageFile)
        if (files.length === 0) return
        e.preventDefault()
        void importImages(files)
      }
      const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes('Files') ?? false
      const onDragOver = (e: DragEvent) => {
        if (!hasFiles(e)) return
        e.preventDefault()
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
      }
      const onDrop = (e: DragEvent) => {
        if (!hasFiles(e) || readOnly()) return
        e.preventDefault()
        const r = host.getBoundingClientRect()
        const at = engine.viewport.screenToWorld({ x: e.clientX - r.left, y: e.clientY - r.top })
        void importImages([...(e.dataTransfer?.files ?? [])].filter(isImageFile), at)
      }
      const onAlt = (e: KeyboardEvent) => {
        if (e.altKey === altHeld) return
        altHeld = e.altKey
        engine.invalidate()
      }
      window.addEventListener('keydown', onAlt)
      window.addEventListener('keyup', onAlt)
      window.addEventListener('paste', onPaste)
      host.addEventListener('dragover', onDragOver)
      host.addEventListener('drop', onDrop)
      const removeImageShortcut = shortcuts.register({
        id: 'image.place',
        keys: 'Mod+Shift+K',
        description: 'Place an image',
        run: pickAndPlace,
        when: () => !readOnly(),
      })

      const updateCursor = () => {
        const name = store.get().tool
        host.style.cursor = name === 'comment' && !panning ? 'crosshair' : panning || name === 'hand' || readOnly() ? 'grab' : name === 'move' ? cursorFor(select.activeHandle, scene, selection.list) : 'crosshair'
      }

      const mac = isMac()
      // PointerEvent.detail is 0 in Chromium, so double clicks are counted here.
      let lastDown = { time: 0, x: 0, y: 0, clicks: 0 }
      const countClicks = (e: PointerEvent) => {
        const near = Math.hypot(e.clientX - lastDown.x, e.clientY - lastDown.y) < 5
        const clicks = near && e.timeStamp - lastDown.time < DOUBLE_CLICK_MS ? lastDown.clicks + 1 : 1
        lastDown = { time: e.timeStamp, x: e.clientX, y: e.clientY, clicks }
      }
      const pointer = (e: PointerEvent): ToolPointer => {
        const r = host.getBoundingClientRect()
        const screen = { x: e.clientX - r.left, y: e.clientY - r.top }
        return {
          screen,
          world: engine.viewport.screenToWorld(screen),
          shift: e.shiftKey,
          alt: e.altKey,
          mod: mac ? e.metaKey : e.ctrlKey,
          clicks: e.type === 'pointerdown' ? lastDown.clicks : 1,
        }
      }

      let handDrag: { x: number; y: number } | null = null
      let touchTap: { x: number; y: number } | null = null
      let textDrag = false
      let vectorDrag = false
      let captured: number | null = null
      const onDown = (e: PointerEvent) => {
        if (e.button !== 0) return
        undo.begin()
        countClicks(e)
        host.setPointerCapture?.(e.pointerId)
        captured = e.pointerId
        if (texts?.editing) {
          const p = pointer(e)
          if (texts.pointerDown(p.world, p.shift, p.clicks)) {
            e.preventDefault()
            textDrag = true
            return
          }
        }
        if (vectors.editing) {
          const p = pointer(e)
          if (vectors.pointerDown(p.world, p.shift)) {
            vectorDrag = true
            return
          }
        }
        // Comments are not part of the document, so they work in view-only files too.
        // A finger drags the view and places a comment when it lifts without moving.
        if (store.get().tool === 'comment' && e.pointerType === 'touch') {
          handDrag = { x: e.clientX, y: e.clientY }
          touchTap = { x: e.clientX, y: e.clientY }
          return
        }
        if (store.get().tool === 'comment') {
          const world = pointer(e).world
          const hit = index.hitTestPoint(world, engine.pageId, { tolerance: 2 / engine.viewport.zoom })
          callbacks.current.onCommentAt?.(world, hit, engine.pageId)
          return
        }
        // A view-only file can be panned but not changed.
        if (store.get().tool === 'hand' || readOnly()) {
          handDrag = { x: e.clientX, y: e.clientY }
          return
        }
        active = chosen()
        active?.down(pointer(e))
        updateCursor()
      }
      const onMove = (e: PointerEvent) => {
        if (textDrag) {
          texts?.pointerMove(pointer(e).world)
          return
        }
        if (vectorDrag) {
          vectors.pointerMove(pointer(e).world, e.altKey)
          return
        }
        if (handDrag) {
          engine.viewport.panBy(e.clientX - handDrag.x, e.clientY - handDrag.y)
          handDrag = { x: e.clientX, y: e.clientY }
          return
        }
        ;(active ?? chosen())?.move(pointer(e))
        updateCursor()
      }
      const onUp = (e: PointerEvent) => {
        // After the tool's last write below.
        queueMicrotask(() => undo.end(true))
        if (captured === e.pointerId) {
          host.releasePointerCapture?.(e.pointerId)
          captured = null
        }
        if (textDrag) {
          textDrag = false
          texts?.pointerUp()
          return
        }
        if (vectorDrag) {
          vectorDrag = false
          vectors.pointerUp()
          return
        }
        if (handDrag) {
          handDrag = null
          const tap = touchTap
          touchTap = null
          if (tap && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) < TAP_SLOP) {
            const world = pointer(e).world
            const hit = index.hitTestPoint(world, engine.pageId, { tolerance: 8 / engine.viewport.zoom })
            callbacks.current.onCommentAt?.(world, hit, engine.pageId)
          }
          return
        }
        const ending = active
        active = null
        ending?.up(pointer(e))
        updateCursor()
      }
      const onCancel = () => {
        queueMicrotask(() => undo.end(true))
        handDrag = null
        touchTap = null
        textDrag = false
        if (vectorDrag) vectors.pointerUp()
        vectorDrag = false
        active?.cancel()
        active = null
      }
      const onLeave = () => (active ?? chosen())?.leave()
      host.addEventListener('pointerdown', onDown)
      host.addEventListener('pointermove', onMove)
      host.addEventListener('pointerup', onUp)
      host.addEventListener('pointercancel', onCancel)
      host.addEventListener('pointerleave', onLeave)

      const unsubscribeSelection = selection.subscribe(() => {
        engine.invalidate()
        presence?.publish({ selection: [...selection.list] })
      })
      const stopPresence = presence ? bindPresence(presence, engine, host, selection) : () => {}
      // Drop selected nodes that a peer or undo removed.
      const unsubscribeFile = file.onChange((change) => {
        if (change.removed.size > 0) selection.retain((id) => scene.has(id))
      })
      let lastTool = store.get().tool
      let lastTab = store.get().rightTab
      const unsubscribeStore = store.subscribe(() => {
        if (store.get().rightTab !== lastTab) {
          // Prototype connections show only with the prototype tab.
          lastTab = store.get().rightTab
          engine.invalidate()
        }
        const toolNow = store.get().tool
        if (toolNow !== lastTool) {
          lastTool = toolNow
          if (toolNow !== 'move' && texts?.editing) texts.stop()
          if (toolNow !== 'move' && vectors.editing) vectors.stop()
          // A path being drawn ends when another tool is picked.
          for (const t of Object.values(canvasTools)) if (t !== chosen()) t.finish?.({ keepTool: true })
        }
        updateCursor()
      })
      updateCursor()
      callbacks.current.onCanvas?.({ engine, host })

      return () => {
        callbacks.current.onCanvas?.(null)
        removeShortcuts.forEach((remove) => remove())
        clipboard.dispose()
        removeImageShortcut()
        removeComponentShortcuts.forEach((remove) => remove())
        window.removeEventListener('paste', onPaste)
        window.removeEventListener('keydown', onAlt)
        window.removeEventListener('keyup', onAlt)
        host.removeEventListener('dragover', onDragOver)
        host.removeEventListener('drop', onDrop)
        undo.destroy()
        detachActions()
        texts?.dispose()
        host.removeEventListener('pointerdown', onDown)
        host.removeEventListener('pointermove', onMove)
        host.removeEventListener('pointerup', onUp)
        host.removeEventListener('pointercancel', onCancel)
        host.removeEventListener('pointerleave', onLeave)
        unsubscribeSelection()
        stopPresence()
        unsubscribeFile()
        unsubscribeStore()
        engine.dispose()
        index.dispose()
        binding.dispose()
        sceneCanvas.remove()
        overlay.remove()
      }
    },
    [file, selection, fileId, store, shortcuts, actions, assets, presence],
  )


  return <CanvasHost mount={mount} />
}

/**
 * Shares this person's page, pointer, selection and view with the others,
 * redraws when they change, and moves the view along with the person being
 * followed. Any change of view
 * other than following, or a click on the canvas, stops following.
 */
function bindPresence(presence: Presence, engine: CanvasEngine, host: HTMLElement, selection: Selection): () => void {
  const viewport = engine.viewport
  presence.publish({ page: engine.pageId, selection: [...selection.list], viewport: viewport.visibleRect, cursor: null })
  let applying = false
  let shown: Rect | null = null
  const follow = () => {
    const person = presence.followed
    presence.publish({ following: person?.clientId ?? null })
    // Two people following each other would zoom out without end.
    if (!person?.viewport || person.page !== engine.pageId || person.following === presence.clientId) return
    if (shown && sameRect(shown, person.viewport)) return
    shown = person.viewport
    applying = true
    viewport.zoomToFit(person.viewport, 0)
    applying = false
  }
  const stopViewport = viewport.subscribe(() => {
    presence.publish({ viewport: viewport.visibleRect })
    // Any other change of view (keys, resize) ends following.
    if (!applying) {
      shown = null
      presence.follow(null)
    }
  })
  const stopPresence = presence.subscribe(() => {
    follow()
    engine.invalidate()
  })
  const onMove = (e: PointerEvent) => {
    const r = host.getBoundingClientRect()
    presence.publish({ cursor: viewport.screenToWorld({ x: e.clientX - r.left, y: e.clientY - r.top }) })
  }
  const onLeave = () => presence.publish({ cursor: null })
  const unfollow = () => presence.follow(null)
  host.addEventListener('pointermove', onMove)
  host.addEventListener('pointerleave', onLeave)
  host.addEventListener('pointerdown', unfollow, true)
  return () => {
    stopViewport()
    stopPresence()
    host.removeEventListener('pointermove', onMove)
    host.removeEventListener('pointerleave', onLeave)
    host.removeEventListener('pointerdown', unfollow, true)
  }
}

function sameRect(a: Rect, b: Rect): boolean {
  return a.minX === b.minX && a.minY === b.minY && a.maxX === b.maxX && a.maxY === b.maxY
}

interface ShortcutHooks {
  /** Ends a mode (path, text or vector editing); true when one ended. */
  escape: () => boolean
  /** Deletes something inside a mode (vector points); true when it did. */
  remove: () => boolean
}

function selectionShortcuts(file: FileDoc, selection: Selection, l: Live, hooks: ShortcutHooks): Shortcut[] {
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
    if (hooks.remove()) return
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
        if (hooks.escape()) return
        const active = l.active()
        if (active && active.gesture !== 'idle') {
          active.cancel()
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
