/**
 * Components and instances (S-01).
 *
 * An instance stores only its own placement, the main component it shows,
 * and its overrides (schema.ts). What it shows is derived here: the main
 * component's content, with overrides and component properties applied, as
 * nodes with derived ids (`I;a;b`, INSTANCE_PATH_SEPARATOR). The
 * InstanceLayer adds those nodes to what a FileDoc reads, so the canvas, the
 * layers panel and hit testing see them like stored nodes, and it turns
 * edits of them into overrides of the instance. An edit of a main component
 * shows in every instance at once, because nothing is copied.
 */
import type { FileChange, FileDoc, FileLayer } from '../file.ts'
import {
  INSTANCE_PATH_SEPARATOR as SEP,
  compareSiblings,
  isDerivedId,
  type ComponentNode,
  type FidmaNode,
  type InstanceNode,
  type InstanceOverrides,
  type NodeId,
  type SceneNode,
} from '../schema.ts'
import { constrainChildren, hasConstrainedChildren, type Size } from './constraints.ts'
import { isAutoLayout, relayout } from './layout.ts'
import { withDetach } from './styles.ts'

/**
 * Fields an instance keeps as its own. Every other field comes from the main
 * component, unless the instance overrides it (override key "").
 */
export const INSTANCE_OWN_FIELDS: ReadonlySet<string> = new Set([
  'id',
  'type',
  'parentId',
  'index',
  'name',
  'visible',
  'locked',
  'x',
  'y',
  'width',
  'height',
  'rotation',
  'flipX',
  'flipY',
  'isMask',
  'constraints',
  'layoutPositioning',
  'layoutSizingHorizontal',
  'layoutSizingVertical',
  'explicitVariableModes',
  'exportSettings',
  'componentId',
  'componentFileId',
  'overrides',
  'componentProperties',
  'componentPropertyReferences',
])

/** Fields an override may not set on a node inside an instance. */
const NOT_OVERRIDABLE: ReadonlySet<string> = new Set([
  'id',
  'type',
  'parentId',
  'index',
  'componentPropertyDefinitions',
  'variantProperties',
  'componentFileId',
])

/** Deepest nesting of instances that is expanded; deeper ones show empty. */
export const MAX_INSTANCE_DEPTH = 16

/** Where main components are looked up. */
export interface ComponentSource {
  /** A stored node of this file or of an enabled library (fileId not null). */
  node(id: NodeId, fileId: string | null): FidmaNode | null
  /** Its stored children in sibling order. */
  children(id: NodeId, fileId: string | null): SceneNode[]
}

/** What an instance shows: itself as read, and its derived content. */
export interface Expansion {
  root: InstanceNode
  /** Derived nodes, parents before children. */
  nodes: SceneNode[]
  /** Every component the content comes from, as `fileId|id` keys (see componentKey). */
  components: Set<string>
}

export function componentKey(id: NodeId, fileId: string | null): string {
  return `${fileId ?? ''}|${id}`
}

/** The main component of an instance, when it can be found. */
export function mainComponent(source: ComponentSource, instance: InstanceNode): ComponentNode | null {
  const main = source.node(instance.componentId, instance.componentFileId)
  return main?.type === 'component' ? main : null
}

/** Reads an override map entry, or undefined. */
function overrideAt(overrides: InstanceOverrides, path: string): Record<string, unknown> | undefined {
  const fields = overrides[path]
  return fields && typeof fields === 'object' ? fields : undefined
}

function clean(fields: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!fields) return {}
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(fields)) if (!NOT_OVERRIDABLE.has(k) && v !== undefined) out[k] = v
  return out
}

/**
 * The instance as it shows: the main component's fields, the instance's own
 * fields, then its overrides of itself.
 */
export function effectiveRoot(instance: InstanceNode, main: ComponentNode | null, rootOverride?: Record<string, unknown>): InstanceNode {
  if (!main) return instance
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(main)) if (!INSTANCE_OWN_FIELDS.has(k)) out[k] = v
  for (const k of INSTANCE_OWN_FIELDS) {
    const v = (instance as unknown as Record<string, unknown>)[k]
    if (v !== undefined) out[k] = v
  }
  Object.assign(out, clean(rootOverride ?? overrideAt(instance.overrides, '')))
  out.type = 'instance'
  return out as unknown as InstanceNode
}

/**
 * Values of component properties for an instance: its own values over the
 * defaults of its main component (or the main's set).
 */
export function propertyValues(source: ComponentSource, instance: InstanceNode, main: ComponentNode): Record<string, string | boolean> {
  const values: Record<string, string | boolean> = {}
  const parent = main.parentId ? source.node(main.parentId, instance.componentFileId) : null
  const defs = { ...(parent?.type === 'component-set' ? parent.componentPropertyDefinitions : {}), ...main.componentPropertyDefinitions }
  for (const [name, def] of Object.entries(defs)) if (def.type !== 'variant') values[name] = def.defaultValue
  for (const [name, value] of Object.entries(instance.componentProperties ?? {})) values[name] = value
  return values
}

/** Applies component property references of a node (S-02); fields set by an override win. */
function applyReferences(node: Record<string, unknown>, props: Record<string, string | boolean>, overridden: Record<string, unknown>): void {
  const refs = node.componentPropertyReferences as SceneNode['componentPropertyReferences']
  if (!refs) return
  if (refs.visible && !('visible' in overridden) && typeof props[refs.visible] === 'boolean') node.visible = props[refs.visible]
  if (refs.characters && !('characters' in overridden) && typeof props[refs.characters] === 'string' && node.type === 'text') {
    const chars = props[refs.characters] as string
    if (chars !== node.characters) {
      node.characters = chars
      // Runs and paragraphs were made for the main's text.
      node.runs = []
      node.paragraphs = []
    }
  }
  if (refs.mainComponent && !('componentId' in overridden) && typeof props[refs.mainComponent] === 'string' && node.type === 'instance') {
    node.componentId = props[refs.mainComponent]
  }
}

/** Overrides for the content of a nested instance at `path`, as seen from it. */
function nestedOverrides(
  own: InstanceOverrides,
  outer: (path: string) => Record<string, unknown> | undefined,
  path: string,
): (p: string) => Record<string, unknown> | undefined {
  return (p: string) => {
    const inner = overrideAt(own, p)
    const fromOuter = outer(p === '' ? path : `${path}${SEP}${p}`)
    if (!inner) return fromOuter
    if (!fromOuter) return inner
    return { ...inner, ...fromOuter }
  }
}

/**
 * Expands an instance. `id` is the id the instance is shown with (its own id,
 * or a derived id when it is nested), `overrides(path)` gives the overrides
 * for a path inside it (the instance itself is "").
 */
function expand(
  source: ComponentSource,
  instance: InstanceNode,
  id: NodeId,
  overrides: (path: string) => Record<string, unknown> | undefined,
  out: Expansion,
  stack: string[],
): InstanceNode {
  const main = mainComponent(source, instance)
  const root = { ...effectiveRoot(instance, main, overrides('')), id }
  if (!main) return root
  const key = componentKey(main.id, instance.componentFileId)
  out.components.add(key)
  if (stack.includes(key) || stack.length >= MAX_INSTANCE_DEPTH) return root
  const props = propertyValues(source, instance, main)
  const fileId = instance.componentFileId
  const walk = (srcParent: NodeId, parentShownId: NodeId, prefix: string) => {
    for (const child of source.children(srcParent, fileId)) {
      const path = prefix === '' ? child.id : `${prefix}${SEP}${child.id}`
      const fields = clean(overrides(path))
      const shown: Record<string, unknown> = { ...child, ...fields, id: `${id}${SEP}${path}`, parentId: parentShownId }
      applyReferences(shown, props, fields)
      out.nodes.push(shown as unknown as SceneNode)
      if (shown.type === 'instance') {
        const nested = shown as unknown as InstanceNode
        const at = out.nodes.length - 1
        const inner = nestedOverrides(nested.overrides ?? {}, overrides, path)
        out.nodes[at] = expand(source, nested, nested.id, inner, out, [...stack, key])
      } else {
        walk(child.id, shown.id as string, path)
      }
    }
  }
  walk(main.id, id, '')
  return root
}

/** Everything an instance shows. */
export function expandInstance(source: ComponentSource, instance: InstanceNode): Expansion {
  const out: Expansion = { root: instance, nodes: [], components: new Set() }
  out.root = expand(source, instance, instance.id, (p) => overrideAt(instance.overrides, p), out, [])
  constrainExpansion(source, instance, out)
  layoutExpansion(out)
  return out
}

/**
 * Children of a resized instance follow their constraints (S-04): the main
 * component's size is where they were placed.
 */
function constrainExpansion(source: ComponentSource, instance: InstanceNode, out: Expansion): void {
  const main = mainComponent(source, instance)
  if (!main) return
  const children = new Map<NodeId, number[]>()
  out.nodes.forEach((n, i) => {
    const list = children.get(n.parentId!)
    if (list) list.push(i)
    else children.set(n.parentId!, [i])
  })
  const visit = (parent: SceneNode, from: Size) => {
    const kids = (children.get(parent.id) ?? []).map((i) => out.nodes[i])
    const patches = constrainChildren(parent, kids, from)
    for (const i of children.get(parent.id) ?? []) {
      const before = out.nodes[i]
      const patch = patches.get(before.id)
      if (!patch) continue
      const after = { ...before, ...patch } as SceneNode
      out.nodes[i] = after
      if (hasConstrainedChildren(after) && (after.width !== before.width || after.height !== before.height)) {
        visit(after, { width: before.width, height: before.height })
      }
    }
  }
  visit(out.root, { width: main.width, height: main.height })
}

/**
 * Runs auto layout on what an instance shows (S-03): its size or overrides
 * may differ from the main component's, which was laid out for its own.
 */
function layoutExpansion(out: Expansion): void {
  const byId = new Map<NodeId, SceneNode>([[out.root.id, out.root]])
  const children = new Map<NodeId, SceneNode[]>()
  for (const n of out.nodes) {
    byId.set(n.id, n)
    const list = children.get(n.parentId!)
    if (list) list.push(n)
    else children.set(n.parentId!, [n])
  }
  const frames = [...byId.values()].filter((n) => isAutoLayout(n)).map((n) => n.id)
  if (frames.length === 0) return
  const index = new Map<NodeId, number>(out.nodes.map((n, i) => [n.id, i]))
  relayout(
    {
      node: (id) => byId.get(id) ?? null,
      children: (id) => children.get(id) ?? [],
      parentOf: (id) => (id === out.root.id ? null : (byId.get(id)?.parentId ?? null)),
      write: (id, patch) => {
        const next = { ...byId.get(id)!, ...patch } as SceneNode
        byId.set(id, next)
        if (id === out.root.id) out.root = next as InstanceNode
        else out.nodes[index.get(id)!] = next
        const parent = next.parentId
        if (id !== out.root.id && parent) {
          const list = children.get(parent)!
          list[list.findIndex((c) => c.id === id)] = next
        }
      },
    },
    frames,
  )
}

/** Splits a derived id into the stored instance and the override path. */
export function splitDerivedId(id: NodeId): { instanceId: NodeId; path: string } {
  const at = id.indexOf(SEP)
  return at < 0 ? { instanceId: id, path: '' } : { instanceId: id.slice(0, at), path: id.slice(at + 1) }
}

/** Overrides with `fields` merged into the entry for `path`. */
export function withOverride(overrides: InstanceOverrides, path: string, fields: Record<string, unknown>): InstanceOverrides {
  const next: InstanceOverrides = { ...overrides }
  next[path] = { ...(next[path] ?? {}), ...clean(fields) }
  if (Object.keys(next[path]).length === 0) delete next[path]
  return next
}

/** Overrides without the entries for `path` and everything under it ("" clears all). */
export function withoutOverrides(overrides: InstanceOverrides, path: string): InstanceOverrides {
  if (path === '') return {}
  const next: InstanceOverrides = {}
  for (const [k, v] of Object.entries(overrides)) {
    if (k !== path && !k.startsWith(`${path}${SEP}`)) next[k] = v
  }
  return next
}

// ---------------------------------------------------------------------------
// The layer
// ---------------------------------------------------------------------------

/** Component lookup in a FileDoc: its own stored nodes and its library snapshots. */
export class FileComponentSource implements ComponentSource {
  private children$: Map<NodeId, SceneNode[]> | null = null
  private libraries = new Map<string, { nodes: Map<NodeId, SceneNode>; children: Map<NodeId, SceneNode[]> }>()
  private readonly file: FileDoc

  constructor(file: FileDoc) {
    this.file = file
  }

  /** Forgets cached children (after the tree or a library changed). */
  reset(structure: boolean, libraries: boolean): void {
    if (structure) this.children$ = null
    if (libraries) this.libraries.clear()
  }

  node(id: NodeId, fileId: string | null): FidmaNode | null {
    if (fileId === null) return this.file.storedNode(id)
    return this.library(fileId)?.nodes.get(id) ?? null
  }

  children(id: NodeId, fileId: string | null): SceneNode[] {
    if (fileId === null) {
      if (!this.children$) this.children$ = this.indexStored()
      return (this.children$.get(id) ?? []).map((n) => (this.file.storedNode(n.id) as SceneNode) ?? n)
    }
    return this.library(fileId)?.children.get(id) ?? []
  }

  private indexStored(): Map<NodeId, SceneNode[]> {
    const out = new Map<NodeId, SceneNode[]>()
    for (const id of this.file.storedIds()) {
      const node = this.file.storedNode(id)
      if (!node || node.type === 'page' || node.parentId === null) continue
      let list = out.get(node.parentId)
      if (!list) out.set(node.parentId, (list = []))
      list.push(node)
    }
    for (const list of out.values()) list.sort(compareSiblings)
    return out
  }

  private library(fileId: string) {
    let lib = this.libraries.get(fileId)
    if (!lib) {
      const snapshot = this.file.record('libraries', fileId)
      if (!snapshot) return null
      const nodes = new Map<NodeId, SceneNode>()
      const children = new Map<NodeId, SceneNode[]>()
      for (const n of snapshot.nodes) nodes.set(n.id, n)
      for (const n of snapshot.nodes) {
        if (n.parentId === null || !nodes.has(n.parentId)) continue
        let list = children.get(n.parentId)
        if (!list) children.set(n.parentId, (list = []))
        list.push(n)
      }
      for (const list of children.values()) list.sort(compareSiblings)
      lib = { nodes, children }
      this.libraries.set(fileId, lib)
    }
    return lib
  }
}

/**
 * Shows instances in a FileDoc (see the module comment). Add it with
 * `addInstanceLayer(file)` before any layer that reads instance content.
 */
export class InstanceLayer implements FileLayer {
  readonly source: FileComponentSource
  private readonly file: FileDoc
  /** Stored instance ids, or null when not scanned yet. */
  private instances: Set<NodeId> | null = null
  private expansions = new Map<NodeId, Expansion>()
  private derived = new Map<NodeId, SceneNode>()
  private dirty = new Set<NodeId>()

  constructor(file: FileDoc) {
    this.file = file
    this.source = new FileComponentSource(file)
  }

  /** The expansion of a stored instance. */
  expansion(id: NodeId): Expansion | null {
    this.ensure()
    return this.expansions.get(id) ?? null
  }

  read(id: NodeId, node: FidmaNode | null): FidmaNode | null | undefined {
    if (node?.type === 'instance' && !isDerivedId(id)) {
      this.ensure()
      return this.expansions.get(id)?.root ?? node
    }
    if (node === null && isDerivedId(id)) {
      this.ensure()
      return this.derived.get(id) ?? null
    }
    return undefined
  }

  *extraNodes(): Iterable<FidmaNode> {
    this.ensure()
    yield* this.derived.values()
  }

  write(id: NodeId, patch: Record<string, unknown>): Record<string, unknown> | null {
    if (isDerivedId(id)) {
      const { instanceId, path } = splitDerivedId(id)
      const instance = this.file.storedNode(instanceId)
      if (instance?.type !== 'instance') return null
      const fields = withDetach(this.file.node(id), patch)
      this.file.updateStored(instanceId, { overrides: withOverride(instance.overrides, path, fields) })
      return null
    }
    const stored = this.file.storedNode(id)
    if (stored?.type !== 'instance') return patch
    patch = withDetach(this.file.node(id), patch)
    const own: Record<string, unknown> = {}
    const inherited: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(patch)) (INSTANCE_OWN_FIELDS.has(k) ? own : inherited)[k] = v
    if (Object.keys(inherited).length > 0) {
      own.overrides = withOverride((own.overrides as InstanceOverrides | undefined) ?? stored.overrides, '', inherited)
    }
    return own
  }

  changed(change: FileChange): void {
    const libraries = change.records.has('libraries')
    this.source.reset(change.structure, libraries)
    if (!this.instances) return
    // Which components changed: a changed node inside a component (or set).
    const changedComponents = new Set<string>()
    const touched = [...change.changed, ...change.removed].filter((id) => !isDerivedId(id))
    for (const id of touched) {
      const node = this.file.storedNode(id)
      if (node?.type === 'instance') {
        this.instances.add(id)
        this.dirty.add(id)
      } else if (!node && this.instances.delete(id)) {
        this.dirty.add(id)
      }
      for (const c of this.componentsAround(id)) changedComponents.add(c)
    }
    // A removed node: the component it was in is unknown, so look at every instance.
    const removedStored = [...change.removed].some((id) => !isDerivedId(id))
    for (const [id, exp] of this.expansions) {
      if (this.dirty.has(id)) continue
      if (removedStored) {
        this.dirty.add(id)
        continue
      }
      for (const key of exp.components) {
        if (changedComponents.has(key) || (libraries && !key.startsWith('|'))) {
          this.dirty.add(id)
          break
        }
      }
    }
    if (this.dirty.size === 0) return
    const before = new Map<NodeId, NodeId[]>()
    for (const id of this.dirty) before.set(id, this.expansions.get(id)?.nodes.map((n) => n.id) ?? [])
    this.ensure()
    for (const [id, oldIds] of before) {
      const exp = this.expansions.get(id)
      const now = new Set(exp?.nodes.map((n) => n.id) ?? [])
      for (const old of oldIds) if (!now.has(old)) change.removed.add(old)
      for (const n of now) change.changed.add(n)
      if (exp) change.changed.add(id)
      if (oldIds.length !== now.size || oldIds.some((o) => !now.has(o))) change.structure = true
    }
  }

  /** Component keys of the components that contain a stored node (itself included). */
  private componentsAround(id: NodeId): string[] {
    const out: string[] = []
    let cur: FidmaNode | null = this.file.storedNode(id)
    for (let guard = 0; cur && guard < 1000; guard++) {
      if (cur.type === 'component') out.push(componentKey(cur.id, null))
      cur = cur.parentId ? this.file.storedNode(cur.parentId) : null
    }
    return out
  }

  private ensure(): void {
    if (!this.instances) {
      this.instances = new Set()
      for (const id of this.file.storedIds()) if (this.file.storedNode(id)?.type === 'instance') this.instances.add(id)
      for (const id of this.instances) this.dirty.add(id)
    }
    if (this.dirty.size === 0) return
    for (const id of this.dirty) {
      const old = this.expansions.get(id)
      if (old) for (const n of old.nodes) this.derived.delete(n.id)
      this.expansions.delete(id)
      const node = this.file.storedNode(id)
      if (node?.type !== 'instance' || !this.instances.has(id)) continue
      const exp = expandInstance(this.source, node)
      this.expansions.set(id, exp)
      for (const n of exp.nodes) this.derived.set(n.id, n)
    }
    this.dirty.clear()
  }
}

/** Adds an InstanceLayer to a file. Returns it and a function that removes it. */
export function addInstanceLayer(file: FileDoc): { layer: InstanceLayer; remove: () => void } {
  const layer = new InstanceLayer(file)
  return { layer, remove: file.addLayer(layer) }
}
