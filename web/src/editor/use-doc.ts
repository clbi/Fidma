import { useSyncExternalStore } from 'react'
import type { FileDoc } from '../doc/file.ts'
import type { FidmaNode, NodeId } from '../doc/schema.ts'
import type { Selection } from './selection.ts'

const noop = () => () => {}

/** A node of the file, re-rendering when it changes. */
export function useNode(file: FileDoc | null, id: NodeId | null): FidmaNode | null {
  return useSyncExternalStore(
    file ? (cb) => file.onChange(cb) : noop,
    () => (file && id ? file.node(id) : null),
  )
}

/** The selected ids, re-rendering when the selection changes. */
export function useSelection(selection: Selection): readonly NodeId[] {
  return useSyncExternalStore(
    (cb) => selection.subscribe(cb),
    () => selection.list,
  )
}
