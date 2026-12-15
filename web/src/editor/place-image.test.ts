import { describe, expect, test } from 'vitest'
import { SpatialIndex } from '../canvas'
import { FileDoc } from '../doc/file.ts'
import type { ImageNode } from '../doc/schema.ts'
import { imageName, placedSize, placeImages } from './place-image.ts'
import { bindScene } from './scene-binding.ts'
import { Selection } from './selection.ts'
import type { ToolContext } from './tools/types.ts'

function setup() {
  const file = FileDoc.create()
  const page = file.pages()[0].id
  const frame = file.addNode('frame', { parentId: page }, { x: 1000, y: 1000, width: 500, height: 500 })
  const { scene } = bindScene(file)
  const ctx: ToolContext = {
    file,
    scene,
    index: new SpatialIndex(scene),
    selection: new Selection(),
    pageId: () => page,
    zoom: () => 1,
    invalidate: () => {},
  }
  return { file, page, frame: frame.id, ctx }
}

test('sizes and names', () => {
  expect(placedSize(800, 600)).toEqual({ width: 800, height: 600 })
  expect(placedSize(8192, 4096)).toEqual({ width: 4096, height: 2048 })
  expect(imageName('Photo 1.final.JPEG')).toBe('Photo 1.final')
  expect(imageName('.png')).toBe('Image')
})

describe('placing', () => {
  test('a row of images centered on the point, with image fills', () => {
    const { file, page, ctx } = setup()
    const ids = placeImages(
      ctx,
      [
        { hash: 'a', width: 100, height: 50, name: 'A' },
        { hash: 'b', width: 60, height: 100, name: 'B' },
      ],
      { x: 0, y: 0 },
    )
    const [a, b] = ids.map((id) => file.node(id) as ImageNode)
    // Total width 100 + 20 + 60 = 180, so the row starts at -90.
    expect(a).toMatchObject({ type: 'image', name: 'A', x: -90, y: -25, width: 100, height: 50, parentId: page })
    expect(b).toMatchObject({ x: 30, y: -50 })
    expect(a.fills).toEqual([{ type: 'image', assetHash: 'a', scaleMode: 'fill', opacity: 1, visible: true }])
  })

  test('into the frame under the point', () => {
    const { file, frame, ctx } = setup()
    const [id] = placeImages(ctx, [{ hash: 'a', width: 100, height: 100, name: 'A' }], { x: 1250, y: 1250 })
    expect(file.node(id)).toMatchObject({ parentId: frame, x: 200, y: 200 })
  })
})
