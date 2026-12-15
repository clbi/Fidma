import { afterEach, describe, expect, it } from 'vitest'
import { attachViewportInput, wheelDelta } from './input'
import { Viewport } from './viewport'

let detach: (() => void) | undefined
afterEach(() => detach?.())

function setup() {
  const el = document.createElement('div')
  document.body.append(el)
  const v = new Viewport()
  v.resize(800, 600, 1)
  detach = attachViewportInput(el, v)
  return { el, v }
}

function pointer(type: string, init: { button?: number; clientX: number; clientY: number }, id = 1, pointerType = 'mouse') {
  // jsdom has no PointerEvent; a MouseEvent with pointerId is enough for the handlers.
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, ...init })
  Object.defineProperties(e, { pointerId: { value: id }, pointerType: { value: pointerType } })
  return e
}

const touch = (type: string, id: number, clientX: number, clientY: number) => pointer(type, { button: 0, clientX, clientY }, id, 'touch')

describe('viewport input', () => {
  it('converts wheel deltas', () => {
    expect(wheelDelta({ deltaX: 0, deltaY: 3, deltaMode: 1, shiftKey: false }, 600)).toEqual({ dx: 0, dy: 48 })
    expect(wheelDelta({ deltaX: 0, deltaY: 10, deltaMode: 0, shiftKey: true }, 600)).toEqual({ dx: 10, dy: 0 })
  })

  it('pans on wheel and zooms on ctrl+wheel', () => {
    const { el, v } = setup()
    el.dispatchEvent(new WheelEvent('wheel', { deltaX: 10, deltaY: 20, cancelable: true }))
    expect(v.state).toEqual({ x: 10, y: 20, zoom: 1 })
    el.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, ctrlKey: true, cancelable: true }))
    expect(v.zoom).toBeCloseTo(Math.E)
  })

  it('pans with space+drag and middle drag', () => {
    const { el, v } = setup()
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space' }))
    el.dispatchEvent(pointer('pointerdown', { button: 0, clientX: 100, clientY: 100 }))
    el.dispatchEvent(pointer('pointermove', { clientX: 150, clientY: 80 }))
    el.dispatchEvent(pointer('pointerup', { clientX: 150, clientY: 80 }))
    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'Space' }))
    expect(v.state).toEqual({ x: -50, y: 20, zoom: 1 })

    el.dispatchEvent(pointer('pointerdown', { button: 1, clientX: 0, clientY: 0 }))
    el.dispatchEvent(pointer('pointermove', { clientX: 10, clientY: 10 }))
    el.dispatchEvent(pointer('pointerup', { clientX: 10, clientY: 10 }))
    expect(v.state).toEqual({ x: -60, y: 10, zoom: 1 })

    // A plain left drag is left to the editor's tools.
    el.dispatchEvent(pointer('pointerdown', { button: 0, clientX: 0, clientY: 0 }))
    el.dispatchEvent(pointer('pointermove', { clientX: 10, clientY: 10 }))
    expect(v.state.x).toBe(-60)
  })

  it('pinches to zoom and pans with two fingers, cancelling the first finger for the tools', () => {
    const { el, v } = setup()
    const seen: string[] = []
    el.addEventListener('pointerdown', (e) => seen.push(`down ${(e as PointerEvent).pointerId}`))
    el.addEventListener('pointermove', (e) => seen.push(`move ${(e as PointerEvent).pointerId}`))
    el.addEventListener('pointercancel', (e) => seen.push(`cancel ${(e as PointerEvent).pointerId}`))
    el.addEventListener('pointerup', (e) => seen.push(`up ${(e as PointerEvent).pointerId}`))

    el.dispatchEvent(touch('pointerdown', 1, 100, 100))
    el.dispatchEvent(touch('pointermove', 1, 102, 100))
    el.dispatchEvent(touch('pointerdown', 2, 202, 100))
    // Spread the fingers to twice the distance around the same center: zoom 2 at (152, 100).
    el.dispatchEvent(touch('pointermove', 1, 52, 100))
    el.dispatchEvent(touch('pointermove', 2, 252, 100))
    expect(v.zoom).toBeCloseTo(2)
    const centerBefore = v.screenToWorld({ x: 152, y: 100 })
    // Move both fingers right by 20: pan.
    el.dispatchEvent(touch('pointermove', 1, 72, 100))
    el.dispatchEvent(touch('pointermove', 2, 272, 100))
    const centerAfter = v.screenToWorld({ x: 172, y: 100 })
    expect(centerAfter.x).toBeCloseTo(centerBefore.x)
    el.dispatchEvent(touch('pointerup', 2, 270, 100))
    el.dispatchEvent(touch('pointermove', 1, 90, 100))
    el.dispatchEvent(touch('pointerup', 1, 90, 100))

    // The tools saw the first finger go down and move, then a cancel, and nothing more.
    expect(seen).toEqual(['down 1', 'move 1', 'cancel 1'])

    // A single finger afterwards goes to the tools again.
    el.dispatchEvent(touch('pointerdown', 3, 10, 10))
    expect(seen.at(-1)).toBe('down 3')
  })
})
