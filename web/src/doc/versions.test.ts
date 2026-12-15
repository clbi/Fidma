import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { FileDoc } from './file.ts'
import { FileUndo } from './undo.ts'
import { decodeBundle, decodeVersion, encodeBundle, restoreVersion } from './versions.ts'

/** A plain picture of a file's content, for comparisons. */
function content(file: FileDoc) {
  return {
    pages: file.ydoc.getArray('pages').toJSON(),
    meta: file.ydoc.getMap('meta').toJSON(),
    nodes: file.ydoc.getMap('nodes').toJSON(),
  }
}

describe('bundles', () => {
  test('round trip', () => {
    const parts = [new Uint8Array([1, 2]), new Uint8Array([]), new Uint8Array([3])]
    expect(decodeBundle(encodeBundle(parts))).toEqual(parts)
    expect(() => decodeBundle(encodeBundle(parts).subarray(0, 5))).toThrow(/truncated/)
  })

  test('a bundle of a snapshot and later updates gives the document', () => {
    const file = FileDoc.create()
    const snapshot = file.encode()
    const updates: Uint8Array[] = []
    file.ydoc.on('update', (u: Uint8Array) => updates.push(u))
    const rect = file.addNode('rectangle', { parentId: file.pages()[0].id }, { name: 'Later' })
    const version = decodeVersion(encodeBundle([snapshot, ...updates]))
    expect(version.node(rect.id)?.name).toBe('Later')
  })
})

describe('restoreVersion', () => {
  function edited() {
    const file = FileDoc.create()
    const page = file.pages()[0].id
    const keep = file.addNode('frame', { parentId: page }, { name: 'Keep', width: 100 })
    const gone = file.addNode('rectangle', { parentId: keep.id }, { name: 'Gone later' })
    const version = decodeVersion(encodeBundle([file.encode()]))
    const before = content(file)

    file.update<'frame'>(keep.id, { name: 'Renamed', width: 300 })
    file.remove(gone.id)
    const added = file.addNode('ellipse', { parentId: page }, { name: 'Added' })
    file.addPage({ name: 'Page 2' })
    return { file, version, before, keep, gone, added }
  }

  test('the live file becomes equal to the version', () => {
    const { file, version, before, keep, gone, added } = edited()
    expect(restoreVersion(file, version)).toBe(true)
    expect(content(file)).toEqual(before)
    expect(file.node(keep.id)?.name).toBe('Keep')
    expect(file.has(gone.id)).toBe(true)
    expect(file.has(added.id)).toBe(false)
    expect(file.pages()).toHaveLength(1)
    // Restoring again changes nothing.
    expect(restoreVersion(file, version)).toBe(false)
  })

  test('a field the version does not have is removed', () => {
    const file = FileDoc.create()
    const page = file.pages()[0].id
    const version = decodeVersion(encodeBundle([file.encode()]))
    file.ydoc.getMap<Y.Map<unknown>>('nodes').get(page)!.set('extra', 1)
    restoreVersion(file, version)
    expect(file.ydoc.getMap<Y.Map<unknown>>('nodes').get(page)!.has('extra')).toBe(false)
  })

  test('restore is one undo step', () => {
    const { file, version, keep } = edited()
    const undo = new FileUndo(file)
    restoreVersion(file, version)
    expect(file.node(keep.id)?.name).toBe('Keep')
    undo.undo()
    expect(file.node(keep.id)?.name).toBe('Renamed')
    expect(file.pages()).toHaveLength(2)
  })

  test('peers get the restore as an ordinary update', () => {
    const { file, version, before } = edited()
    const peer = FileDoc.fromUpdate(file.encode())
    file.ydoc.on('update', (u: Uint8Array) => Y.applyUpdate(peer.ydoc, u))
    restoreVersion(file, version)
    expect(content(peer)).toEqual(before)
  })
})
