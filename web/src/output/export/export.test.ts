import { describe, expect, it } from 'vitest'
import { Scene } from '../../canvas/scene.ts'
import { recordingCanvas, node } from '../../canvas/testing.ts'
import type { TextMeasurer } from '../../canvas/text.ts'
import { solid, type FidmaNode } from '../../doc/schema.ts'
import {
  exportBounds,
  exportFileName,
  exportNode,
  exportNodes,
  fontsOf,
  imageHashes,
  isolate,
  recordNode,
  uniqueNames,
  type ExportCanvas,
  type ExportEnv,
} from './export.ts'
import { writePdf } from './pdf.ts'
import { arcSweep, parseCssColor, parseFont, RecordingContext } from './recorder.ts'
import { pathData, writeSvg } from './svg.ts'
import { makeZip } from './zip.ts'

const RED = { r: 1, g: 0, b: 0, a: 1 }
const BLUE = { r: 0, g: 0, b: 1, a: 1 }

const size = (font: string) => Number(/(\d+(?:\.\d+)?)px/.exec(font)?.[1] ?? 10)
const mono: TextMeasurer = {
  width: (text, font) => [...text].length * size(font) * 0.5,
  metrics: (font) => ({ ascent: size(font) * 0.8, descent: size(font) * 0.2 }),
}

function testEnv(): ExportEnv & { canvases: ReturnType<typeof recordingCanvas>[] } {
  const canvases: ReturnType<typeof recordingCanvas>[] = []
  return {
    canvases,
    createCanvas: (w, h) => {
      const c = recordingCanvas(w, h)
      canvases.push(c)
      const out = c as unknown as ExportCanvas
      out.toBlob = (cb: BlobCallback, type?: string) => cb(new Blob([`${c.width}x${c.height}`], { type }))
      return out
    },
    measurer: () => mono,
    loadFonts: async () => {},
    imageToDataUrl: async () => 'data:image/png;base64,AAAA',
    pdf: {
      pixels: async (img) => ({ width: img.width, height: img.height, rgba: new Uint8Array(img.width * img.height * 4).fill(255) }),
      rasterizeText: async () => ({ pixels: { width: 2, height: 2, rgba: new Uint8Array(16) }, x: 0, y: -10, width: 20, height: 12 }),
    },
  }
}

function doc(): { scene: Scene; nodes: FidmaNode[] } {
  const nodes: FidmaNode[] = [
    node('page', { id: 'p', parentId: null }),
    node('frame', { id: 'f', parentId: 'p', name: 'Card', x: 100, y: 50, width: 200, height: 100, fills: [solid(RED)] }),
    node('rectangle', { id: 'r', parentId: 'f', name: 'Box', x: 10, y: 10, width: 50, height: 40, fills: [solid(BLUE)] }),
    // Spills outside the frame, which clips it.
    node('rectangle', { id: 'big', parentId: 'f', x: -50, y: -50, width: 500, height: 500 }),
    node('rectangle', { id: 'sibling', parentId: 'p', x: 0, y: 0, width: 10, height: 10 }),
  ]
  return { scene: Scene.fromNodes(nodes, ['p']), nodes }
}

describe('recorder', () => {
  it('flattens paths to device coordinates', () => {
    const rec = new RecordingContext(100, 100)
    rec.setTransform(2, 0, 0, 2, 10, 0)
    rec.beginPath()
    rec.rect(0, 0, 5, 5)
    rec.fillStyle = 'rgba(255, 0, 0, 1)'
    rec.fill()
    const [op] = rec.list().ops
    expect(op.type).toBe('fill')
    expect(pathData(op.type === 'fill' ? op.path : [])).toBe('M10 0L20 0L20 10L10 10Z')
  })

  it('turns arcs into Béziers and keeps clips through save and restore', () => {
    const rec = new RecordingContext(100, 100)
    rec.beginPath()
    rec.moveTo(10, 0)
    rec.arcTo(20, 0, 20, 20, 10)
    rec.save()
    rec.clip()
    rec.beginPath()
    rec.arc(50, 50, 10, 0, Math.PI * 2)
    rec.fillStyle = '#00ff00'
    rec.fill('evenodd')
    rec.restore()
    rec.fill()
    const [inner, outer] = rec.list().ops
    expect(inner.clip).not.toBeNull()
    expect(outer.clip).toBeNull()
    if (inner.type !== 'fill') throw new Error('fill expected')
    expect(inner.rule).toBe('evenodd')
    expect(inner.path.filter((c) => c[0] === 'C')).toHaveLength(4)
    const end = inner.path.at(-1)!
    expect(end[0]).toBe('C')
    expect((end as number[]).slice(-2).map((v) => Math.round(v as number))).toEqual([60, 50])
  })

  it('follows the canvas rules for arc sweeps', () => {
    expect(arcSweep(0, Math.PI * 4, false)).toBeCloseTo(Math.PI * 2)
    expect(arcSweep(0, -Math.PI / 2, false)).toBeCloseTo((3 * Math.PI) / 2)
    expect(arcSweep(0, Math.PI / 2, true)).toBeCloseTo((-3 * Math.PI) / 2)
  })

  it('parses colours and fonts', () => {
    expect(parseCssColor('rgba(255, 0, 0, 0.5)')).toEqual({ r: 1, g: 0, b: 0, a: 0.5 })
    expect(parseCssColor('#0000ff')).toEqual({ r: 0, g: 0, b: 1, a: 1 })
    expect(parseFont('italic 700 16px "My Font", sans-serif')).toEqual({ style: 'italic', weight: 700, size: 16, family: '"My Font", sans-serif' })
  })
})

describe('isolate and bounds', () => {
  it('copies only the subtree and measures clipped frames by their box', () => {
    const { scene } = doc()
    const iso = isolate(scene, 'f')!
    expect(iso.nodes.map((n) => n.id).sort()).toEqual(['big', 'f', 'r'])
    expect(iso.scene.has('sibling')).toBe(false)
    expect(exportBounds(iso, false)).toEqual({ minX: 100, minY: 50, maxX: 300, maxY: 150 })
  })

  it('includes strokes outside the box and children of groups', () => {
    const nodes: FidmaNode[] = [
      node('page', { id: 'p', parentId: null }),
      node('rectangle', { id: 'r', parentId: 'p', x: 0, y: 0, width: 10, height: 10, strokes: [solid(RED)], strokeWeight: 4, strokeAlign: 'outside', strokeJoin: 'round' }),
    ]
    const iso = isolate(Scene.fromNodes(nodes, ['p']), 'r')!
    expect(exportBounds(iso, false)).toEqual({ minX: -4, minY: -4, maxX: 14, maxY: 14 })
  })

  it('lists images and fonts of the subtree', () => {
    const t = node('text', { parentId: 'p', characters: 'Hi', runs: [{ start: 0, end: 1, style: { fontWeight: 700 } }] })
    const img = node('rectangle', { parentId: 'p', fills: [{ type: 'image', assetHash: 'abc', scaleMode: 'fill', opacity: 1, visible: true }] })
    expect(imageHashes([img as never])).toEqual(['abc'])
    expect(fontsOf([t as never])).toEqual(['400 16px Inter, sans-serif', '700 16px Inter, sans-serif'])
  })
})

describe('names', () => {
  it('adds the scale or suffix and cleans the name', () => {
    expect(exportFileName('Card', { format: 'png', scale: 2, suffix: '' })).toBe('Card@2x.png')
    expect(exportFileName('a/b', { format: 'svg', scale: 2, suffix: '' })).toBe('a-b.svg')
    expect(exportFileName('Icon', { format: 'png', scale: 1, suffix: '-small' })).toBe('Icon-small.png')
    expect(uniqueNames(['a.png', 'b.png', 'A.png'])).toEqual(['a.png', 'b.png', 'A 2.png'])
  })
})

describe('export', () => {
  it('renders rasters at the scale and on white for JPG', async () => {
    const { scene } = doc()
    const env = testEnv()
    const png = await exportNode(scene, 'f', { format: 'png', scale: 2, suffix: '' }, env)
    expect(png.name).toBe('Card@2x.png')
    expect(await png.blob.text()).toBe('400x200')
    await exportNode(scene, 'r', { format: 'jpg', scale: 1, suffix: '' }, env)
    const jpg = env.canvases[1]
    const white = jpg.calls.find((c) => c.op === 'fillRect' && c.style?.fillStyle === '#ffffff')
    expect(white?.style?.composite).toBe('destination-over')
  })

  it('writes SVG with the frame clip, fills and text', async () => {
    const { scene } = doc()
    const nodes = [...[...scene.sceneNodeIds()].map((id) => scene.get(id)!), scene.get('p')!]
    nodes.push(node('text', { id: 't', parentId: 'f', x: 20, y: 60, characters: 'Hej & <då>', fills: [solid(BLUE)] }))
    const withText = Scene.fromNodes(nodes, ['p'])
    const file = await exportNode(withText, 'f', { format: 'svg', scale: 3, suffix: '' }, testEnv())
    expect(file.name).toBe('Card.svg')
    const svg = await file.blob.text()
    expect(svg).toMatch(/^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" width="200" height="100" viewBox="0 0 200 100"/)
    expect(svg).toContain('<path d="M0 0L200 0L200 100L0 100Z" fill="rgb(255,0,0)"/>')
    expect(svg).toContain('<clipPath id="clip')
    expect(svg).toContain('fill="rgb(0,0,255)"')
    expect(svg).toContain('font-family="Inter, sans-serif" font-size="16"')
    expect(svg).toContain('>&amp;</text>')
    expect(svg).toContain('>&lt;då&gt;</text>')
  })

  it('writes gradients as SVG gradients in their own space', async () => {
    const nodes: FidmaNode[] = [
      node('page', { id: 'p', parentId: null }),
      node('rectangle', {
        id: 'g',
        parentId: 'p',
        width: 100,
        height: 50,
        fills: [{ type: 'linear-gradient', stops: [{ position: 0, color: RED }, { position: 1, color: BLUE }], transform: [1, 0, 0, 1, 0, 0], opacity: 1, visible: true }],
      }),
    ]
    const list = recordNode(isolate(Scene.fromNodes(nodes, ['p']), 'g')!, { measurer: () => mono })
    const svg = await writeSvg(list, async () => '')
    expect(svg).toContain('<linearGradient id="grad1" gradientUnits="userSpaceOnUse" x1="0" y1="0.5" x2="1" y2="0.5" gradientTransform="matrix(100 0 0 50 0 0)">')
    const pdf = new TextDecoder('latin1').decode(await writePdf(list, testEnv().pdf))
    expect(pdf).toContain('/ShadingType 2')
    expect(pdf).toContain('/Pattern cs /P1 scn')
  })

  it('writes a PDF with a valid cross-reference table', async () => {
    const { scene } = doc()
    const file = await exportNode(scene, 'f', { format: 'pdf', scale: 1, suffix: '' }, testEnv())
    const bytes = new Uint8Array(await file.blob.arrayBuffer())
    const text = new TextDecoder('latin1').decode(bytes)
    expect(text.startsWith('%PDF-1.7')).toBe(true)
    expect(text).toContain('/MediaBox [0 0 200 100]')
    const start = Number(/startxref\n(\d+)/.exec(text)![1])
    expect(text.slice(start, start + 4)).toBe('xref')
    const entries = [...text.slice(start).matchAll(/(\d{10}) 00000 n/g)].map((m) => Number(m[1]))
    entries.forEach((offset, i) => expect(text.slice(offset).startsWith(`${i + 1} 0 obj`)).toBe(true))
    expect(text).toContain('1 0 0 rg')
    expect(text).toContain('W n')
  })

  it('exports every setting of every node, with the PNG default', async () => {
    const { scene, nodes } = doc()
    const withSettings = nodes.map((n) =>
      n.id === 'r' ? ({ ...n, exportSettings: [{ format: 'svg', scale: 1, suffix: '' }, { format: 'png', scale: 2, suffix: '' }] } as FidmaNode) : n,
    )
    scene.reset(withSettings, ['p'])
    const files = await exportNodes(scene, ['f', 'r'], testEnv())
    expect(files.map((f) => f.name)).toEqual(['Card.png', 'Box.svg', 'Box@2x.png'])
  })
})

describe('zip', () => {
  it('stores files with names and CRCs', async () => {
    const zip = await makeZip([
      { name: 'a.txt', blob: new Blob(['hello']) },
      { name: 'å.txt', blob: new Blob(['']) },
    ])
    const bytes = new Uint8Array(await zip.arrayBuffer())
    const view = new DataView(bytes.buffer)
    expect(view.getUint32(0, true)).toBe(0x04034b50)
    // CRC-32 of "hello".
    expect(view.getUint32(14, true)).toBe(0x3610a686)
    const end = bytes.length - 22
    expect(view.getUint32(end, true)).toBe(0x06054b50)
    expect(view.getUint16(end + 10, true)).toBe(2)
  })
})
