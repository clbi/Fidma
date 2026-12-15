import { describe, expect, test } from 'vitest'
import { Scene } from '../../canvas/scene.ts'
import { node, recordingCanvas } from '../../canvas/testing.ts'
import { DEFAULT_TRANSITION, type FidmaNode, type Reaction } from '../../doc/schema.ts'
import { PrototypePlayer } from '../prototype/player.ts'
import { hitTest } from './hit.ts'
import { overlayBox, presentLayout } from './layout.ts'
import { Presenter } from './presenter.ts'
import { presentShareUrl } from './share.ts'

describe('layout', () => {
  test('shows a frame whole and never enlarged without a device', () => {
    const l = presentLayout({ w: 1064, h: 864 }, { w: 500, h: 400 }, 'none')
    expect(l).toEqual({ device: null, screen: { x: 282, y: 232, w: 500, h: 400 }, scale: 1 })
    const big = presentLayout({ w: 1064, h: 864 }, { w: 2000, h: 1000 }, 'none')
    expect(big.scale).toBe(0.5)
    expect(big.screen.w).toBe(1000)
  })

  test('fits a device and fills its width', () => {
    const l = presentLayout({ w: 1000, h: 1000 }, { w: 780, h: 3000 }, 'phone')
    const k = Math.min(1, 936 / 872)
    expect(l.device?.scale).toBeCloseTo(k)
    expect(l.screen.w).toBeCloseTo(390 * k)
    expect(l.scale).toBeCloseTo((390 * k) / 780)
  })

  test('places overlays', () => {
    const screen = { x: 0, y: 0, w: 400, h: 800 }
    expect(overlayBox(screen, 1, { w: 200, h: 100 }, 'center')).toEqual({ x: 100, y: 350, w: 200, h: 100 })
    expect(overlayBox(screen, 1, { w: 200, h: 100 }, 'bottom')).toEqual({ x: 100, y: 700, w: 200, h: 100 })
    expect(overlayBox(screen, 2, { w: 100, h: 100 }, 'right')).toEqual({ x: 200, y: 300, w: 200, h: 200 })
  })

  test('share links open present mode at a frame', () => {
    expect(presentShareUrl('/share/abc', 'n1', 'https://fidma.test')).toBe('https://fidma.test/share/abc?present=1&node=n1')
    expect(presentShareUrl('https://x.test/share/abc', null)).toBe('https://x.test/share/abc?present=1')
  })
})

const go = (to: string): Reaction => ({ trigger: 'click', action: { type: 'navigate', destinationId: to, transition: { ...DEFAULT_TRANSITION, type: 'dissolve', durationMs: 200 } } })

function prototype() {
  const nodes: FidmaNode[] = [
    node('page', { id: 'p', parentId: null, prototypeDevice: 'none' }),
    node('frame', { id: 'a', parentId: 'p', index: 'a2', x: 0, y: 0, width: 400, height: 300 }),
    node('frame', { id: 'clip', parentId: 'a', index: 'a0', x: 0, y: 0, width: 100, height: 100 }),
    node('rectangle', { id: 'hidden', parentId: 'clip', index: 'a0', x: 150, y: 150, width: 50, height: 50 }),
    node('rectangle', { id: 'btn', parentId: 'a', index: 'a1', x: 200, y: 200, width: 100, height: 50, reactions: [go('b')] }),
    node('frame', { id: 'b', parentId: 'p', index: 'a1', x: 1000, y: 0, width: 400, height: 300 }),
  ]
  return Scene.fromNodes(nodes, ['p'])
}

describe('hitTest', () => {
  test('finds the deepest node and respects clipping', () => {
    const scene = prototype()
    expect(hitTest(scene, 'a', { x: 210, y: 210 })).toBe('btn')
    expect(hitTest(scene, 'a', { x: 160, y: 160 })).toBe('a')
    expect(hitTest(scene, 'a', { x: 50, y: 50 })).toBe('clip')
    expect(hitTest(scene, 'a', { x: 500, y: 50 })).toBeNull()
  })
})

describe('Presenter', () => {
  function setup() {
    const scene = prototype()
    const player = new PrototypePlayer(scene, 'p')
    const main = recordingCanvas(10, 10)
    const ctx = main.ctx as unknown as Record<string, unknown>
    ctx.roundRect = () => {}
    ctx.strokeRect = () => {}
    let now = 0
    const frames: (() => void)[] = []
    const presenter = new Presenter(main as unknown as HTMLCanvasElement, scene, player, {
      createCanvas: (w, h) => recordingCanvas(w, h) as unknown as HTMLCanvasElement,
      now: () => now,
      requestFrame: (cb) => frames.push(cb),
    })
    presenter.resize(1064, 864, 1)
    // Runs the frames queued so far (an animation queues the next one).
    const flush = () => frames.splice(0).forEach((f) => f())
    return { presenter, player, main, flush, tick: (ms: number) => (now += ms) }
  }

  test('clicks hotspots, animates the transition and flashes hints on a miss', () => {
    const { presenter, player, main, flush, tick } = setup()
    flush()
    // The 400 × 300 frame is centred: its top left is at (332, 282).
    presenter.click(332 + 10, 282 + 10)
    expect(player.view.frameId).toBe('a')
    expect(presenter.hotspotBoxes()).toEqual([{ x: 532, y: 482, w: 100, h: 50 }])
    main.calls.length = 0
    flush()
    expect(main.calls.filter((c) => c.op === 'fillRect' && c.style?.fillStyle === 'rgba(13, 153, 255, 0.25)')).toHaveLength(1)

    presenter.click(332 + 210, 282 + 210)
    expect(player.view.frameId).toBe('b')
    main.calls.length = 0
    tick(100)
    flush()
    // Halfway through a dissolve both screens are drawn, the new one half faded in.
    const images = main.calls.filter((c) => c.op === 'drawImage')
    expect(images).toHaveLength(2)
    expect(images[1].style?.globalAlpha).toBeCloseTo(1 - (1 - 0.5) ** 3)
    tick(200)
    main.calls.length = 0
    flush()
    expect(main.calls.filter((c) => c.op === 'drawImage')).toHaveLength(1)
    presenter.dispose()
  })
})
