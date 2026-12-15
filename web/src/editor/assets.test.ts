import 'fake-indexeddb/auto'
import { describe, expect, test, vi } from 'vitest'
import { FileAssets, hashBlob, LocalAssetStore, ServerAssetStore } from './assets.ts'

const png = () => new Blob([new Uint8Array([137, 80, 78, 71, 1, 2, 3])], { type: 'image/png' })
const EMPTY_SHA = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'

describe('assets', () => {
  test('hash is hex sha-256', async () => {
    expect(await hashBlob(new Blob([]))).toBe(EMPTY_SHA)
  })

  test('local store keeps blobs by hash', async () => {
    const local = new LocalAssetStore()
    const hash = await local.put(png())
    expect(hash).toMatch(/^[0-9a-f]{64}$/)
    expect((await local.get(hash))?.size).toBe(7)
    expect(await local.get('nope')).toBeNull()
  })

  test('server store posts the bytes with the CSRF header', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ hash: 'abc' }), { status: 201 }))
    const server = new ServerAssetStore('f1', { fetch: fetch as unknown as typeof globalThis.fetch })
    expect(await server.put(png())).toBe('abc')
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/api/v1/files/f1/assets')
    expect(init.method).toBe('POST')
    expect((init.headers as Record<string, string>)['X-Fidma-CSRF']).toBe('1')
    expect(await server.url('abc')).toBe('/api/v1/files/f1/assets/abc')
  })

  test('file assets upload in the background and load from the server when not local', async () => {
    const put = vi.fn(async () => {
      throw new Error('offline')
    })
    const server = { put, url: async (h: string) => `/server/${h}` }
    const assets = new FileAssets(new LocalAssetStore(), server)
    const hash = await assets.put(png())
    expect(put).toHaveBeenCalled()
    await Promise.resolve()
    expect(assets.pending.has(hash)).toBe(true)
    expect(await assets.url('0'.repeat(64))).toBe(`/server/${'0'.repeat(64)}`)
  })
})
