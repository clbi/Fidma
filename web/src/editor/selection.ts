/**
 * The local user's selection: an ordered set of node ids. Presence (K-01)
 * shares it with others through awareness; it is never stored in the file.
 */
import type { NodeId } from '../doc/schema.ts'

export class Selection {
  private ids: NodeId[] = []
  private listeners = new Set<() => void>()

  get size(): number {
    return this.ids.length
  }

  /** Selected ids in the order they were selected. Read-only; replaced on change. */
  get list(): readonly NodeId[] {
    return this.ids
  }

  has(id: NodeId): boolean {
    return this.ids.includes(id)
  }

  set(ids: Iterable<NodeId>): void {
    const next = [...new Set(ids)]
    if (next.length === this.ids.length && next.every((id, i) => id === this.ids[i])) return
    this.ids = next
    this.emit()
  }

  add(ids: Iterable<NodeId>): void {
    this.set([...this.ids, ...ids])
  }

  toggle(id: NodeId): void {
    this.set(this.has(id) ? this.ids.filter((x) => x !== id) : [...this.ids, id])
  }

  clear(): void {
    this.set([])
  }

  /** Removes ids for which `keep` returns false, e.g. nodes deleted by a peer. */
  retain(keep: (id: NodeId) => boolean): void {
    this.set(this.ids.filter(keep))
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private emit(): void {
    for (const l of this.listeners) l()
  }
}
