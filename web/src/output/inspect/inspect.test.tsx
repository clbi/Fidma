import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { FileDoc } from '../../doc/file.ts'
import { installSystems } from '../../doc/systems/index.ts'
import { createStyleFrom } from '../../doc/systems/styles.ts'
import type { FidmaNode, Paint } from '../../doc/schema.ts'
import { cssColorValue, nodeCSS, paintCSS, textStyleCSS } from './css.ts'
import { collectAssets, collectColors, collectTextStyles, subtree } from './inspect.ts'
import { InspectPanel } from './InspectPanel.tsx'
import { measure } from './measure.ts'

afterEach(cleanup)

const red: Paint = { type: 'solid', color: { r: 1, g: 0, b: 0, a: 1 }, opacity: 1, visible: true }
const blue: Paint = { type: 'solid', color: { r: 0, g: 0, b: 1, a: 1 }, opacity: 0.5, visible: true }

function setup() {
  const file = FileDoc.create()
  installSystems(file)
  const page = file.addPage({ name: 'Page 1' })
  const card = file.addNode('frame', { parentId: page.id }, {
    name: 'Card', x: 10, y: 20, width: 320, height: 200, fills: [red], cornerRadius: 8,
    layoutMode: 'vertical', itemSpacing: 12, paddingTop: 16, paddingRight: 16, paddingBottom: 16, paddingLeft: 16,
    effects: [{ type: 'drop-shadow', color: { r: 0, g: 0, b: 0, a: 0.25 }, offset: { x: 0, y: 4 }, radius: 8, spread: 0, visible: true }],
  })
  const title = file.addNode('text', { parentId: card.id }, {
    name: 'Title', characters: 'Hello world', fills: [blue],
    style: { fontFamily: 'Inter', fontWeight: 700, italic: false, fontSize: 24, lineHeight: { unit: 'px', value: 32 }, letterSpacing: { unit: 'px', value: 0 }, textCase: 'original', textDecoration: 'none' },
  })
  const photo = file.addNode('rectangle', { parentId: card.id }, {
    name: 'Photo', width: 100, height: 80, fills: [{ type: 'image', assetHash: 'abc', scaleMode: 'fill', opacity: 1, visible: true }],
  })
  return { file, page, card, title, photo }
}

describe('css', () => {
  test('colours and gradients', () => {
    expect(cssColorValue({ r: 1, g: 0.5, b: 0, a: 1 })).toBe('#FF8000')
    expect(cssColorValue({ r: 0, g: 0, b: 1, a: 1 }, 0.5)).toBe('rgba(0, 0, 255, 0.5)')
    expect(
      paintCSS({ type: 'linear-gradient', transform: [1, 0, 0, 1, 0, 0], opacity: 1, visible: true, stops: [
        { position: 0, color: { r: 1, g: 1, b: 1, a: 1 } },
        { position: 1, color: { r: 0, g: 0, b: 0, a: 1 } },
      ] }),
    ).toBe('linear-gradient(90deg, #FFFFFF 0%, #000000 100%)')
    expect(paintCSS({ ...red, visible: false })).toBeNull()
  })

  test('a frame with auto layout and a text layer', () => {
    const { file, card, title } = setup()
    const frame = nodeCSS(file, file.node(card.id)!)
    expect(frame).toEqual(expect.arrayContaining([
      'width: 320px;', 'height: 200px;', 'display: flex;', 'flex-direction: column;', 'gap: 12px;', 'padding: 16px 16px 16px 16px;',
      'background: #FF0000;', 'border-radius: 8px;', 'box-shadow: 0 4px 8px 0 rgba(0, 0, 0, 0.25);',
    ]))
    expect(frame.some((l) => l.startsWith('position'))).toBe(false)
    const text = nodeCSS(file, file.node(title.id)!)
    expect(text).toEqual(expect.arrayContaining(['color: rgba(0, 0, 255, 0.5);', 'font-family: "Inter";', 'font-size: 24px;', 'font-weight: 700;', 'line-height: 32px;']))
    expect(textStyleCSS({ letterSpacing: { unit: 'percent', value: 5 }, textCase: 'upper' })).toEqual(['letter-spacing: 0.05em;', 'text-transform: uppercase;'])
  })
})

describe('collections', () => {
  test('colours with styles, text styles and assets', () => {
    const { file, card, title, photo } = setup()
    createStyleFrom(file, card.id, 'fillStyleId', 'Brand/Red')
    const nodes = subtree(file, [card.id])
    expect(nodes.map((n) => n.id)).toEqual([card.id, title.id, photo.id])
    const colors = collectColors(file, nodes)
    expect(colors.find((c) => c.value === '#FF0000')?.style).toBe('Brand/Red')
    expect(colors.map((c) => c.value)).toContain('rgba(0, 0, 255, 0.5)')
    const texts = collectTextStyles(file, nodes)
    expect(texts).toHaveLength(1)
    expect(texts[0]).toMatchObject({ sample: 'Hello world', uses: 1, style: { fontFamily: 'Inter', fontSize: 24 } })
    expect(collectAssets(nodes).map((n: FidmaNode) => n.id)).toEqual([photo.id])
  })
})

describe('measure', () => {
  const r = (minX: number, minY: number, maxX: number, maxY: number) => ({ minX, minY, maxX, maxY })
  test('gap between layers side by side', () => {
    expect(measure(r(0, 0, 10, 10), r(30, 0, 40, 10))).toEqual([{ from: { x: 10, y: 5 }, to: { x: 30, y: 5 }, value: 20 }])
    expect(measure(r(0, 50, 10, 60), r(0, 0, 10, 20)).map((m) => m.value)).toEqual([30])
    expect(measure(r(0, 0, 10, 10), r(20, 20, 30, 30)).map((m) => m.value)).toEqual([10, 10])
  })
  test('edges of a layer inside another', () => {
    expect(measure(r(10, 20, 30, 40), r(0, 0, 100, 100)).map((m) => m.value)).toEqual([10, 70, 20, 60])
  })
})

describe('InspectPanel', () => {
  test('shows size and CSS of one layer and copies it', async () => {
    const { file, page, card } = setup()
    const copy = vi.fn(async () => {})
    render(<InspectPanel file={file} ids={[card.id]} pageId={page.id} copy={copy} />)
    expect(screen.getByRole('region', { name: 'Card' })).toHaveTextContent('320')
    expect(screen.getByLabelText('CSS code')).toHaveTextContent('display: flex;')
    fireEvent.click(screen.getByLabelText('Copy CSS'))
    await waitFor(() => expect(copy).toHaveBeenCalledWith(expect.stringContaining('width: 320px;')))
    expect(screen.getByLabelText('Copy CSS')).toHaveTextContent('Copied')
    fireEvent.click(screen.getByLabelText('Copy #FF0000'))
    expect(copy).toHaveBeenLastCalledWith('#FF0000')
  })

  test('lists what the page uses without a selection and exports assets', async () => {
    const { file, page, photo } = setup()
    const exportNode = vi.fn(async () => {})
    render(<InspectPanel file={file} ids={[]} pageId={page.id} exportNode={exportNode} />)
    expect(screen.queryByLabelText('CSS code')).toBeNull()
    expect(screen.getByRole('region', { name: 'Text styles' })).toHaveTextContent('Inter 700')
    fireEvent.click(screen.getByLabelText('Export Photo'))
    await waitFor(() => expect(exportNode).toHaveBeenCalledWith(file, expect.objectContaining({ id: photo.id }), undefined))
  })
})
