import { describe, expect, test } from 'vitest'
import { Scene } from '../canvas'
import { FileDoc } from '../doc/file.ts'
import { bindScene } from '../editor/scene-binding.ts'
import { anchorAt, pinPoint } from './anchor.ts'

function setup() {
  const file = new FileDoc()
  const page = file.addPage({ name: 'P' })
  const rect = file.addNode('rectangle', { parentId: page.id }, { x: 100, y: 50, width: 40, height: 20 })
  const { scene } = bindScene(file)
  return { file, page: page.id, rect: rect.id, scene: scene as Scene }
}

describe('comment anchors', () => {
  test('a pin on a node moves with it', () => {
    const { file, page, rect, scene } = setup()
    const a = anchorAt(scene, page, { x: 110, y: 55 }, rect)
    expect(a).toMatchObject({ pageId: page, x: 110, y: 55, nodeId: rect, offsetX: 10, offsetY: 5 })
    file.update<'rectangle'>(rect, { x: 200, y: 0 })
    expect(pinPoint(scene, a)).toEqual({ x: 210, y: 5 })
  })

  test('a pin on the canvas, or of a removed node, stays put', () => {
    const { file, page, rect, scene } = setup()
    expect(anchorAt(scene, page, { x: 1, y: 2 }, null)).toEqual({ pageId: page, x: 1, y: 2 })
    const a = anchorAt(scene, page, { x: 110, y: 55 }, rect)
    file.remove(rect)
    expect(pinPoint(scene, a)).toEqual({ x: 110, y: 55 })
  })
})
