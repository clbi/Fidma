/**
 * Pointer, wheel and gesture input that moves the viewport (C-02):
 *
 * - Wheel or two-finger trackpad scroll pans. Shift+wheel pans sideways.
 * - Ctrl/Cmd+wheel zooms at the cursor. Trackpad pinch arrives as a wheel
 *   event with ctrlKey in Chrome, Edge and Firefox; Safari sends gesture
 *   events, handled too.
 * - Space+drag and middle-button drag pan.
 *
 * Keyboard zoom shortcuts (Shift+1, Shift+0, +, -) belong to the editor's
 * shortcut registry (E-01); they call the Viewport methods directly.
 */
import type { Viewport } from './viewport'

export interface ViewportInputOptions {
  /** Zoom speed for ctrl+wheel and pinch; the zoom changes by exp(-deltaY * speed). Default 0.01. */
  zoomSpeed?: number
  /** Called when panning with space or the middle button starts and stops, e.g. to change the cursor. */
  onPanningChange?: (panning: boolean) => void
}

/** Lines and pages in WheelEvent.deltaMode, converted to pixels. */
const LINE_HEIGHT = 16

export function wheelDelta(e: Pick<WheelEvent, 'deltaX' | 'deltaY' | 'deltaMode' | 'shiftKey'>, pageHeight: number) {
  const unit = e.deltaMode === 1 ? LINE_HEIGHT : e.deltaMode === 2 ? pageHeight : 1
  let dx = e.deltaX * unit
  let dy = e.deltaY * unit
  // A mouse wheel with Shift scrolls sideways (most browsers swap this already; Chrome on Windows does not).
  if (e.shiftKey && dx === 0) {
    dx = dy
    dy = 0
  }
  return { dx, dy }
}

interface GestureEvent extends UIEvent {
  scale: number
  clientX: number
  clientY: number
}

/** Attaches input handlers to the element that hosts the canvas. Returns a function that removes them. */
export function attachViewportInput(element: HTMLElement, viewport: Viewport, options: ViewportInputOptions = {}): () => void {
  const zoomSpeed = options.zoomSpeed ?? 0.01
  let spaceDown = false
  let drag: { pointerId: number; x: number; y: number } | null = null
  let gestureScale = 1

  const local = (clientX: number, clientY: number) => {
    const r = element.getBoundingClientRect()
    return { x: clientX - r.left, y: clientY - r.top }
  }

  const onWheel = (e: WheelEvent) => {
    e.preventDefault()
    if (e.ctrlKey || e.metaKey) {
      const { dy } = wheelDelta({ deltaX: 0, deltaY: e.deltaY, deltaMode: e.deltaMode, shiftKey: false }, viewport.height)
      viewport.zoomBy(Math.exp(-dy * zoomSpeed), local(e.clientX, e.clientY))
      return
    }
    const { dx, dy } = wheelDelta(e, viewport.height)
    viewport.panBy(-dx, -dy)
  }

  const isTyping = (target: EventTarget | null) =>
    target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.code !== 'Space' || isTyping(e.target)) return
    e.preventDefault()
    if (!spaceDown) {
      spaceDown = true
      options.onPanningChange?.(true)
    }
  }
  const onKeyUp = (e: KeyboardEvent) => {
    if (e.code !== 'Space' || !spaceDown) return
    spaceDown = false
    if (!drag) options.onPanningChange?.(false)
  }
  const onBlur = () => {
    if (spaceDown) {
      spaceDown = false
      options.onPanningChange?.(false)
    }
  }

  const onPointerDown = (e: PointerEvent) => {
    if (!(spaceDown && e.button === 0) && e.button !== 1) return
    e.preventDefault()
    // Stop the editor's tools from seeing this drag.
    e.stopImmediatePropagation()
    drag = { pointerId: e.pointerId, x: e.clientX, y: e.clientY }
    element.setPointerCapture?.(e.pointerId)
    if (e.button === 1) options.onPanningChange?.(true)
  }
  const onPointerMove = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.pointerId) return
    e.stopImmediatePropagation()
    viewport.panBy(e.clientX - drag.x, e.clientY - drag.y)
    drag.x = e.clientX
    drag.y = e.clientY
  }
  const onPointerUp = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.pointerId) return
    e.stopImmediatePropagation()
    drag = null
    element.releasePointerCapture?.(e.pointerId)
    if (!spaceDown) options.onPanningChange?.(false)
  }

  // Safari trackpad pinch.
  const onGestureStart = (e: Event) => {
    e.preventDefault()
    gestureScale = 1
  }
  const onGestureChange = (e: Event) => {
    e.preventDefault()
    const g = e as GestureEvent
    viewport.zoomBy(g.scale / gestureScale, local(g.clientX, g.clientY))
    gestureScale = g.scale
  }

  const capture = { capture: true }
  element.addEventListener('wheel', onWheel, { passive: false })
  element.addEventListener('pointerdown', onPointerDown, capture)
  element.addEventListener('pointermove', onPointerMove, capture)
  element.addEventListener('pointerup', onPointerUp, capture)
  element.addEventListener('pointercancel', onPointerUp, capture)
  element.addEventListener('gesturestart', onGestureStart)
  element.addEventListener('gesturechange', onGestureChange)
  window.addEventListener('keydown', onKeyDown)
  window.addEventListener('keyup', onKeyUp)
  window.addEventListener('blur', onBlur)

  return () => {
    element.removeEventListener('wheel', onWheel)
    element.removeEventListener('pointerdown', onPointerDown, capture)
    element.removeEventListener('pointermove', onPointerMove, capture)
    element.removeEventListener('pointerup', onPointerUp, capture)
    element.removeEventListener('pointercancel', onPointerUp, capture)
    element.removeEventListener('gesturestart', onGestureStart)
    element.removeEventListener('gesturechange', onGestureChange)
    window.removeEventListener('keydown', onKeyDown)
    window.removeEventListener('keyup', onKeyUp)
    window.removeEventListener('blur', onBlur)
  }
}
