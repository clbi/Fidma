import { beforeEach, expect, test } from 'vitest'
import { FileDoc } from '../doc/file.ts'
import { bindClipboard, resetLastCopy } from './clipboard-binding.ts'
import { Selection } from './selection.ts'

/** A DataTransfer stand-in: jsdom has none. */
class FakeTransfer {
  data = new Map<string, string>()
  setData(type: string, value: string) {
    this.data.set(type, value)
  }
  getData(type: string) {
    return this.data.get(type) ?? ''
  }
}

function fire(target: EventTarget, type: 'copy' | 'cut' | 'paste', transfer: FakeTransfer, from?: EventTarget) {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: transfer })
  ;(from ?? target).dispatchEvent(event)
  return event
}

function setup(visible = { minX: 0, minY: 0, maxX: 1000, maxY: 800 }, readOnly = false) {
  const file = FileDoc.create()
  const page = file.pages()[0].id
  const frame = file.addNode('frame', { parentId: page }, { name: 'Card', x: 100, y: 50, width: 200, height: 100 })
  const box = file.addNode('rectangle', { parentId: page }, { name: 'Box', x: 10, y: 20, width: 30, height: 40 })
  const selection = new Selection()
  const host = document.createElement('div')
  document.body.append(host)
  const binding = bindClipboard(host, {
    file,
    fileId: 'f1',
    selection,
    pageId: () => page,
    visible: () => visible,
    readOnly: () => readOnly,
  })
  return { file, page, frame, box, selection, host, binding }
}

beforeEach(() => resetLastCopy())

test('copy and paste in view keeps the position and selects the copy', () => {
  const { file, page, box, selection, host } = setup()
  selection.set([box.id])
  const transfer = new FakeTransfer()
  expect(fire(host, 'copy', transfer).defaultPrevented).toBe(true)
  expect(transfer.getData('text/plain')).toBe('Box')
  fire(host, 'paste', transfer)
  const [copy] = selection.list
  expect(copy).not.toBe(box.id)
  expect(file.parentOf(copy)).toBe(page)
  expect(file.node(copy)).toMatchObject({ name: 'Box', x: 10, y: 20 })
})

test('paste out of view centres the nodes in the view', () => {
  const { file, box, selection, host } = setup({ minX: 1000, minY: 1000, maxX: 1200, maxY: 1200 })
  selection.set([box.id])
  const transfer = new FakeTransfer()
  fire(host, 'copy', transfer)
  fire(host, 'paste', transfer)
  expect(file.node(selection.list[0])).toMatchObject({ x: 1085, y: 1080 })
})

test('paste with a frame selected goes into the frame, centred', () => {
  const { file, frame, box, selection, host } = setup()
  selection.set([box.id])
  const transfer = new FakeTransfer()
  fire(host, 'copy', transfer)
  selection.set([frame.id])
  fire(host, 'paste', transfer)
  const [copy] = selection.list
  expect(file.parentOf(copy)).toBe(frame.id)
  expect(file.node(copy)).toMatchObject({ x: 85, y: 30 })
})

test('cut removes the nodes; paste in place puts them back where they were', () => {
  const { file, page, box, selection, host, binding } = setup()
  selection.set([box.id])
  fire(host, 'cut', new FakeTransfer())
  expect(file.has(box.id)).toBe(false)
  expect(selection.size).toBe(0)
  const [copy] = binding.pasteInPlace()
  expect(file.parentOf(copy)).toBe(page)
  expect(file.node(copy)).toMatchObject({ x: 10, y: 20 })
})

test('events from text fields and view-only files are left alone', () => {
  const ro = setup(undefined, true)
  ro.selection.set([ro.box.id])
  const transfer = new FakeTransfer()
  expect(fire(ro.host, 'cut', transfer).defaultPrevented).toBe(true)
  expect(ro.file.has(ro.box.id)).toBe(true)
  expect(fire(ro.host, 'paste', transfer).defaultPrevented).toBe(false)

  const { host, box, selection } = setup()
  selection.set([box.id])
  const input = document.createElement('input')
  host.append(input)
  expect(fire(host, 'copy', new FakeTransfer(), input).defaultPrevented).toBe(false)
})
