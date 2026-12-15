import { describe, expect, it, vi } from 'vitest'
import { applyToPoint } from './math'
import { MAX_ZOOM, MIN_ZOOM, Viewport } from './viewport'

function vp() {
  const v = new Viewport()
  v.resize(800, 600, 2)
  return v
}

describe('Viewport', () => {
  it('maps world and screen both ways, matching the matrix', () => {
    const v = vp()
    v.set({ x: 100, y: 50, zoom: 2 })
    const s = v.worldToScreen({ x: 110, y: 60 })
    expect(s).toEqual({ x: 20, y: 20 })
    expect(v.screenToWorld(s)).toEqual({ x: 110, y: 60 })
    expect(applyToPoint(v.matrix, { x: 110, y: 60 })).toEqual(s)
    expect(v.visibleRect).toEqual({ minX: 100, minY: 50, maxX: 500, maxY: 350 })
  })

  it('pans by screen pixels', () => {
    const v = vp()
    v.set({ zoom: 2 })
    v.panBy(100, -50)
    expect(v.state).toEqual({ x: -50, y: 25, zoom: 2 })
  })

  it('zooms around the cursor', () => {
    const v = vp()
    v.set({ x: 10, y: 20, zoom: 1 })
    const cursor = { x: 300, y: 200 }
    const before = v.screenToWorld(cursor)
    v.zoomBy(3.7, cursor)
    const after = v.screenToWorld(cursor)
    expect(after.x).toBeCloseTo(before.x)
    expect(after.y).toBeCloseTo(before.y)
    expect(v.zoom).toBeCloseTo(3.7)
  })

  it('clamps the zoom', () => {
    const v = vp()
    v.zoomBy(1e9)
    expect(v.zoom).toBe(MAX_ZOOM)
    v.zoomBy(1e-12)
    expect(v.zoom).toBe(MIN_ZOOM)
  })

  it('steps through zoom levels', () => {
    const v = vp()
    v.zoomStep(1)
    expect(v.zoom).toBe(2)
    v.set({ zoom: 0.3 })
    v.zoomStep(-1)
    expect(v.zoom).toBe(0.25)
  })

  it('zooms to fit a rect, centred and padded', () => {
    const v = vp()
    v.zoomToFit({ minX: 0, minY: 0, maxX: 1000, maxY: 100 }, 50)
    expect(v.zoom).toBeCloseTo(0.7)
    const c = v.worldToScreen({ x: 500, y: 50 })
    expect(c.x).toBeCloseTo(400)
    expect(c.y).toBeCloseTo(300)
    v.zoomToFit({ minX: 0, minY: 0, maxX: 10, maxY: 10 }, 50, 1)
    expect(v.zoom).toBe(1)
  })

  it('notifies listeners', () => {
    const v = vp()
    const fn = vi.fn()
    v.subscribe(fn)
    v.panBy(1, 1)
    v.resize(800, 600, 2) // unchanged: no event
    expect(fn).toHaveBeenCalledTimes(1)
  })
})
