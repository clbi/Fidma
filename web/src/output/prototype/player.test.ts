import { describe, expect, test } from 'vitest'
import { Scene } from '../../canvas/scene.ts'
import { node } from '../../canvas/testing.ts'
import { DEFAULT_TRANSITION, type FidmaNode, type PrototypeAction, type Reaction } from '../../doc/schema.ts'
import { ease, PrototypePlayer, transitionFrame, type PlayerTransition } from './player.ts'

const push = { ...DEFAULT_TRANSITION, type: 'push' as const, direction: 'left' as const }
const go = (to: string, trigger: Reaction['trigger'] = 'click'): Reaction => ({ trigger, action: { type: 'navigate', destinationId: to, transition: push } })
const overlay = (to: string, closeOnOutsideClick = true): Reaction => ({
  trigger: 'click',
  action: { type: 'overlay', destinationId: to, position: 'center', closeOnOutsideClick, background: true, transition: DEFAULT_TRANSITION },
})
const act = (action: PrototypeAction): Reaction => ({ trigger: 'click', action })

function setup(extra: FidmaNode[] = [], flows: { id: string; name: string; startNodeId: string }[] = []) {
  const nodes: FidmaNode[] = [
    node('page', { id: 'p', parentId: null, flows }),
    node('frame', { id: 'home', parentId: 'p', index: 'a3' }),
    node('group', { id: 'card', parentId: 'home', index: 'a0', reactions: [go('detail')] }),
    node('rectangle', { id: 'cardBg', parentId: 'card', index: 'a0' }),
    node('rectangle', { id: 'menuButton', parentId: 'home', index: 'a1', reactions: [overlay('menu')] }),
    node('rectangle', { id: 'tip', parentId: 'home', index: 'a2', reactions: [go('detail', 'hover')] }),
    node('frame', { id: 'detail', parentId: 'p', index: 'a2' }),
    node('rectangle', { id: 'backButton', parentId: 'detail', index: 'a0', reactions: [act({ type: 'back' })] }),
    node('frame', { id: 'menu', parentId: 'p', index: 'a1' }),
    node('rectangle', { id: 'close', parentId: 'menu', index: 'a0', reactions: [act({ type: 'close-overlay' })] }),
    // Links to a node that is not a screen are ignored.
    node('rectangle', { id: 'broken', parentId: 'home', index: 'a4', reactions: [go('cardBg')] }),
    ...extra,
  ]
  const scene = Scene.fromNodes(nodes, ['p'])
  return { scene, player: new PrototypePlayer(scene, 'p') }
}

describe('PrototypePlayer', () => {
  test('starts on the first flow, else the top left frame', () => {
    expect(setup().player.view.frameId).toBe('home')
    expect(setup([], [{ id: 'f', name: 'Flow', startNodeId: 'detail' }]).player.view.frameId).toBe('detail')
    expect(setup().player.screens()).toEqual(['home', 'detail', 'menu'])
    const moved = setup([], [])
    const scene = Scene.fromNodes(
      [...['p', 'home', 'detail', 'menu'].map((id) => moved.scene.get(id)!)].map((n) =>
        n.id === 'home' ? { ...n, x: 500 } : n.id === 'menu' ? { ...n, y: 400 } : n,
      ),
      ['p'],
    )
    expect(new PrototypePlayer(scene, 'p').screens()).toEqual(['detail', 'home', 'menu'])
  })

  test('navigates on click from the nearest node with a reaction and goes back', () => {
    const { player } = setup()
    const seen: (PlayerTransition | null)[] = []
    player.subscribe((_, t) => seen.push(t))
    expect(player.click('cardBg')).toBe(true)
    expect(player.view.frameId).toBe('detail')
    expect(seen[0]).toEqual({ kind: 'screen', from: 'home', to: 'detail', transition: push, reverse: false })
    expect(player.click('backButton')).toBe(true)
    expect(player.view.frameId).toBe('home')
    expect(seen[1]).toEqual({ kind: 'screen', from: 'detail', to: 'home', transition: push, reverse: true })
    expect(player.click('broken')).toBe(false)
    expect(player.click('home')).toBe(false)
  })

  test('opens overlays, ignores the screen below and closes on an outside click', () => {
    const { player } = setup()
    player.click('menuButton')
    expect(player.view.overlays.map((o) => o.frameId)).toEqual(['menu'])
    expect(player.hotspots()).toEqual(['close'])
    expect(player.click('cardBg')).toBe(true)
    expect(player.view).toEqual({ frameId: 'home', overlays: [] })
    player.click('menuButton')
    expect(player.click('close')).toBe(true)
    expect(player.view.overlays).toEqual([])
  })

  test('keeps an overlay open on outside clicks when asked', () => {
    const { player } = setup([node('rectangle', { id: 'sticky', parentId: 'home', reactions: [overlay('menu', false)] })])
    player.click('sticky')
    expect(player.click(null)).toBe(false)
    expect(player.view.overlays).toHaveLength(1)
  })

  test('shows a hover destination only while hovering', () => {
    const { player } = setup()
    expect(player.hoverStart('tip')).toBe(true)
    expect(player.view.frameId).toBe('detail')
    player.hoverEnd()
    expect(player.view.frameId).toBe('home')
    expect(player.canGoBack).toBe(false)
  })

  test('lists hotspots of the current screen and restarts', () => {
    const { player } = setup()
    expect(player.hotspots().sort()).toEqual(['card', 'menuButton', 'tip'])
    player.click('card')
    player.restart()
    expect(player.view.frameId).toBe('home')
    expect(player.canGoBack).toBe(false)
  })
})

describe('transitions', () => {
  test('eases', () => {
    expect(ease('linear', 0.5)).toBe(0.5)
    expect(ease('ease-in', 0.5)).toBe(0.125)
    expect(ease('ease-out', 0.5)).toBe(0.875)
    expect(ease('ease-in-out', 0.5)).toBe(0.5)
  })

  test('push moves both screens; back plays it in reverse', () => {
    const t = { ...push, easing: 'linear' as const }
    expect(transitionFrame(t, 0.25)).toEqual({ from: { dx: -0.25, dy: 0, opacity: 1 }, to: { dx: 0.75, dy: 0, opacity: 1 } })
    // Going back at the start: the leaving screen is where the forward one ended.
    expect(transitionFrame(t, 0, true)).toEqual({ from: { dx: 0, dy: 0, opacity: 1 }, to: { dx: -1, dy: 0, opacity: 1 } })
    expect(transitionFrame(t, 1, true)).toEqual({ from: { dx: 1, dy: 0, opacity: 1 }, to: { dx: 0, dy: 0, opacity: 1 } })
  })

  test('slide and dissolve move only the incoming screen', () => {
    const slide = { ...DEFAULT_TRANSITION, type: 'slide-in' as const, direction: 'up' as const, easing: 'linear' as const }
    expect(transitionFrame(slide, 0.5).to).toEqual({ dx: 0, dy: 0.5, opacity: 1 })
    expect(transitionFrame(slide, 0.5).from).toEqual({ dx: 0, dy: 0, opacity: 1 })
    const fade = { ...DEFAULT_TRANSITION, type: 'dissolve' as const, easing: 'linear' as const }
    expect(transitionFrame(fade, 0.3).to.opacity).toBe(0.3)
  })
})
