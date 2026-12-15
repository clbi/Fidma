/**
 * Undo and redo for one person (D-05). Only edits made through this client's
 * FileDoc are undone; others' edits in the same file stay. Each write is one
 * step unless it is part of a group (begin/end), such as a drag that writes
 * on every pointer move. The selection before and after a step is kept with
 * it and restored on undo and redo.
 */
import * as Y from 'yjs'
import { DOC_KEYS, RECORD_KEYS } from './schema.ts'
import type { FileDoc } from './file.ts'

export interface UndoOptions<S> {
  /** Reads the current selection, to keep with each step. */
  getSelection?: () => S
  /** Restores a selection on undo and redo. */
  setSelection?: (selection: S) => void
}

export interface UndoState {
  canUndo: boolean
  canRedo: boolean
}

type StackEvent = { stackItem: { meta: Map<unknown, unknown> }; type: 'undo' | 'redo' }

const BEFORE = 'selectionBefore'
const AFTER = 'selectionAfter'

export class FileUndo<S = unknown> {
  readonly manager: Y.UndoManager
  private readonly file: FileDoc
  private readonly getSelection?: () => S
  private readonly setSelection?: (selection: S) => void
  private readonly listeners = new Set<(state: UndoState) => void>()
  private groupDepth = 0
  /** Selection when the step being recorded started. */
  private selectionAtStart: S | undefined

  constructor(file: FileDoc, options: UndoOptions<S> = {}) {
    this.file = file
    this.getSelection = options.getSelection
    this.setSelection = options.setSelection
    const doc = file.ydoc
    this.manager = new Y.UndoManager([
      doc.getMap(DOC_KEYS.nodes),
      doc.getArray(DOC_KEYS.pages),
      ...RECORD_KEYS.map((key) => doc.getMap(DOC_KEYS[key])),
    ], {
      trackedOrigins: new Set([file.localOrigin]),
      // Separate writes are separate steps; groups merge explicitly.
      captureTimeout: 0,
    })
    doc.on('beforeTransaction', this.onBeforeTransaction)
    this.manager.on('stack-item-added', this.onAdded)
    this.manager.on('stack-item-updated', this.onUpdated)
    this.manager.on('stack-item-popped', this.onPopped)
    this.manager.on('stack-cleared', this.emit)
  }

  get state(): UndoState {
    return { canUndo: this.manager.canUndo(), canRedo: this.manager.canRedo() }
  }

  /** Calls `listener` when canUndo or canRedo may have changed. Returns an unsubscribe. */
  onChange(listener: (state: UndoState) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Undoes the last step. Returns false when there was nothing to undo. */
  undo(): boolean {
    this.end(true)
    // The selection after the last step is whatever it is now.
    const top = this.manager.undoStack[this.manager.undoStack.length - 1]
    if (top && this.getSelection) top.meta.set(AFTER, this.getSelection())
    return this.manager.undo() !== null
  }

  /** Redoes the last undone step. Returns false when there was nothing to redo. */
  redo(): boolean {
    this.end(true)
    return this.manager.redo() !== null
  }

  /**
   * Starts a group: every write until the matching end() is one step. Groups
   * nest; the outermost pair counts.
   */
  begin(): void {
    if (this.groupDepth++ === 0) {
      this.manager.stopCapturing()
      this.manager.captureTimeout = Number.POSITIVE_INFINITY
    }
  }

  /** Ends a group started with begin(). With `all`, ends every open group. */
  end(all = false): void {
    if (this.groupDepth === 0) return
    this.groupDepth = all ? 0 : this.groupDepth - 1
    if (this.groupDepth === 0) {
      this.manager.captureTimeout = 0
      this.manager.stopCapturing()
    }
  }

  /** Runs `fn` as one step. */
  group<R>(fn: () => R): R {
    this.begin()
    try {
      return fn()
    } finally {
      this.end()
    }
  }

  /** Forgets every step, for example after loading another version. */
  clear(): void {
    this.end(true)
    this.manager.clear()
  }

  destroy(): void {
    this.file.ydoc.off('beforeTransaction', this.onBeforeTransaction)
    this.manager.destroy()
    this.listeners.clear()
  }

  private readonly emit = () => {
    const state = this.state
    for (const listener of this.listeners) listener(state)
  }

  private readonly onBeforeTransaction = (tr: Y.Transaction) => {
    if (tr.origin === this.file.localOrigin && this.getSelection) this.selectionAtStart = this.getSelection()
  }

  private readonly onAdded = ({ stackItem, type }: StackEvent) => {
    // An undo step recorded from a local write; redo steps made by undo()
    // get their selections in onPopped.
    // The editor usually changes the selection after the write (select the
    // new node), so a step's selection after is read when the next step
    // starts, or when undo() is called.
    if (type === 'undo' && this.getSelection && !stackItem.meta.has(BEFORE)) {
      stackItem.meta.set(BEFORE, this.selectionAtStart)
      stackItem.meta.set(AFTER, this.selectionAtStart)
      const stack = this.manager.undoStack
      const previous = stack[stack.length - 2]
      if (previous) previous.meta.set(AFTER, this.selectionAtStart)
    }
    this.emit()
  }

  private readonly onUpdated = () => this.emit()

  private readonly onPopped = ({ stackItem, type }: StackEvent) => {
    // The step moved to the other stack as a new item: carry the selections over.
    const other = type === 'undo' ? this.manager.redoStack : this.manager.undoStack
    const moved = other[other.length - 1]
    if (moved) for (const [k, v] of stackItem.meta) moved.meta.set(k, v)
    if (this.setSelection && stackItem.meta.has(BEFORE)) {
      this.setSelection((type === 'undo' ? stackItem.meta.get(BEFORE) : stackItem.meta.get(AFTER)) as S)
    }
    this.emit()
  }
}
