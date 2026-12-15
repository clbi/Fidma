import { expect, test } from 'vitest'
import { ImageCache } from './images'

const flush = () => new Promise((r) => setTimeout(r, 0))

test('an image found nowhere stays missing without throwing', async () => {
  const cache = new ImageCache(async () => null)
  expect(cache.get('a')).toBeUndefined()
  await flush()
  expect(cache.get('a')).toBeUndefined()
})

test('an image set while its URL resolves wins over the load', async () => {
  let resolve!: (url: string | null) => void
  const cache = new ImageCache(() => new Promise((r) => (resolve = r)))
  expect(cache.get('a')).toBeUndefined()
  const bitmap = { width: 2, height: 3 } as unknown as ImageBitmap
  cache.set('a', bitmap)
  resolve(null)
  await flush()
  expect(cache.get('a')).toBe(bitmap)
})
