import { expect, test } from 'vitest'
import { FileDoc } from '../doc/file.ts'
import { openEditorFile, seedIfEmpty } from './open-file.ts'

test('an empty file gets one page with sample shapes, once', () => {
  const file = new FileDoc()
  seedIfEmpty(file)
  seedIfEmpty(file)
  expect(file.pages()).toHaveLength(1)
  expect(file.children(file.pages()[0].id).length).toBeGreaterThan(0)
})

test('opening the same file twice shares one FileDoc', async () => {
  const [a, b] = await Promise.all([openEditorFile('shared'), openEditorFile('shared')])
  expect(a.file).toBe(b.file)
  expect(a.file.pages()).toHaveLength(1)
  a.close()
  b.close()
})
