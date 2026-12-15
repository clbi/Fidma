import { afterEach, describe, expect, test, vi } from 'vitest'
import { Scene } from '../canvas/scene.ts'
import { node, recordingCanvas } from '../canvas/testing.ts'
import { FileDoc } from '../doc/file.ts'
import type { FidmaNode } from '../doc/schema.ts'
import type { ExportCanvas } from './export/export.ts'
import { MAX_THUMBNAIL_BYTES, renderThumbnail, thumbnailScale, thumbnailTarget, ThumbnailUploader, uploadThumbnail } from './thumbnail.ts'

const mono = { width: (t: string) => t.length * 8, metrics: () => ({ ascent: 12, descent: 4 }) }

function env() {
  const canvases: ReturnType<typeof recordingCanvas>[] = []
  return {
    canvases,
    createCanvas: (w: number, h: number) => {
      const c = recordingCanvas(w, h)
      canvases.push(c)
      const out = c as unknown as ExportCanvas
      out.toBlob = (cb: BlobCallback, type?: string) => cb(new Blob([`${c.width}x${c.height}`], { type }))
      return out
    },
    measurer: () => mono,
    loadFonts: async () => {},
  }
}

describe('thumbnail target', () => {
  test('uses the first frame of the first page', () => {
    const nodes: FidmaNode[] = [
      node('page', { id: 'p', parentId: null }),
      node('rectangle', { id: 'r', parentId: 'p', index: 'a0', x: -500, width: 10 }),
      node('frame', { id: 'f1', parentId: 'p', index: 'a1', x: 0, y: 0, width: 1280, height: 800 }),
      node('frame', { id: 'f2', parentId: 'p', index: 'a2', x: 2000 }),
    ]
    const t = thumbnailTarget(Scene.fromNodes(nodes, ['p']))
    expect(t).toEqual({ pageId: 'p', nodeId: 'f1', bounds: { minX: 0, minY: 0, maxX: 1280, maxY: 800 } })
    expect(thumbnailScale(t!.bounds)).toBe(0.5)
    expect(thumbnailScale({ minX: 0, minY: 0, maxX: 10, maxY: 10 })).toBe(2)
  })

  test('shows the whole page without frames, and nothing for an empty file', async () => {
    const nodes: FidmaNode[] = [
      node('page', { id: 'p', parentId: null }),
      node('rectangle', { parentId: 'p', x: 0, y: 0, width: 100, height: 100 }),
      node('ellipse', { parentId: 'p', x: 200, y: 50, width: 100, height: 100 }),
    ]
    const scene = Scene.fromNodes(nodes, ['p'])
    expect(thumbnailTarget(scene)).toEqual({ pageId: 'p', nodeId: null, bounds: { minX: 0, minY: 0, maxX: 300, maxY: 150 } })
    const e = env()
    const png = await renderThumbnail(scene, e)
    expect(await png!.text()).toBe('600x300')
    // The page background is drawn behind loose shapes.
    expect(e.canvases[0].calls.some((c) => c.op === 'fillRect')).toBe(true)
    const empty = Scene.fromNodes([node('page', { id: 'q', parentId: null })], ['q'])
    expect(await renderThumbnail(empty, env())).toBeNull()
  })
})

describe('ThumbnailUploader', () => {
  afterEach(() => vi.useRealTimers())

  function setup() {
    vi.useFakeTimers()
    const file = FileDoc.create()
    const page = file.pages()[0]
    const render = vi.fn(async () => new Blob(['png']))
    const upload = vi.fn(async () => {})
    const uploader = new ThumbnailUploader(file, 'id', { delayMs: 1000, render, upload })
    return { file, page: page.id, render, upload, uploader }
  }

  test('uploads once after local edits settle', async () => {
    const { file, page, upload } = setup()
    file.addNode('rectangle', { parentId: page })
    await vi.advanceTimersByTimeAsync(500)
    file.addNode('rectangle', { parentId: page })
    await vi.advanceTimersByTimeAsync(999)
    expect(upload).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(upload).toHaveBeenCalledTimes(1)
  })

  test('ignores remote changes and uploads pending edits when stopped', async () => {
    const { file, page, upload, uploader } = setup()
    const other = FileDoc.fromUpdate(file.encode())
    other.addNode('rectangle', { parentId: page })
    file.applyUpdate(other.encode())
    await vi.advanceTimersByTimeAsync(5000)
    expect(upload).not.toHaveBeenCalled()
    file.addNode('rectangle', { parentId: page })
    await uploader.stop()
    expect(upload).toHaveBeenCalledTimes(1)
  })

  test('tries a smaller size when the image is too large', async () => {
    const { file, page, render, upload } = setup()
    render.mockResolvedValueOnce(new Blob([new Uint8Array(MAX_THUMBNAIL_BYTES + 1)]))
    file.addNode('rectangle', { parentId: page })
    await vi.advanceTimersByTimeAsync(1000)
    expect(render).toHaveBeenLastCalledWith(file, 320, 200)
    expect(upload).toHaveBeenCalledTimes(1)
  })

  test('sends the PNG with the CSRF header', async () => {
    const fetchFn = vi.fn(async () => new Response(null, { status: 204 }))
    await uploadThumbnail('abc', new Blob(['x'], { type: 'image/png' }), fetchFn as unknown as typeof fetch)
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/api/v1/files/abc/thumbnail')
    expect(init.method).toBe('PUT')
    expect((init.headers as Record<string, string>)['X-Fidma-CSRF']).toBe('1')
  })
})
