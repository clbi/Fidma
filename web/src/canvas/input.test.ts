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

function pointer(type: string, init: { button?: number; clientX: number; clientY: number }) {
  // jsdom has no PointerEvent; a MouseEvent with pointerId is enough for the handlers.
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, ...init })
  Object.defineProperty(e, 'pointerId', { value: 1 })
  return e
}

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
})
