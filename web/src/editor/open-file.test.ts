import { expect, test } from 'vitest'
import { FileDoc } from '../doc/file.ts'
import { openEditorFile, seedIfEmpty } from './open-file.ts'

test('an empty file gets one page, once', () => {
  const file = new FileDoc()
  seedIfEmpty(file)
  seedIfEmpty(file)
  expect(file.pages()).toHaveLength(1)
})

test('opening the same file twice shares one FileDoc', async () => {
  const [a, b] = await Promise.all([openEditorFile('shared'), openEditorFile('shared')])
  expect(a.file).toBe(b.file)
  expect(a.file.pages()).toHaveLength(1)
  a.close()
  b.close()
})
