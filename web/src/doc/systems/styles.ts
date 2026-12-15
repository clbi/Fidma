/**
 * Styles and variables (S-05).
 *
 * Styles are named values shared in a file: paints (fills and strokes),
 * text styles, effects and layout grids. Variables are named colours,
 * numbers, strings and booleans in collections with modes (Light, Dark).
 * Both live in the file's record maps (schema.ts) or in the snapshot of an
 * enabled library (S-06).
 *
 * Nodes point at them (fillStyleId, boundVariables, ...). The StyleLayer
 * resolves those pointers as nodes are read, so a style or variable change
 * shows everywhere at once, and a node shows the mode its frame chose.
 * Writing a field that a style or variable drives detaches it.
 */
import type { FileChange, FileDoc, FileLayer } from '../file.ts'
import {
  INSTANCE_PATH_SEPARATOR,
  indexBetween,
  isDerivedId,
  newNodeId,
  solid,
  type Color,
  type FidmaNode,
  type NodeId,
  type Paint,
  type RecordKey,
  type Style,
  type StyleType,
  type Variable,
  type VariableCollection,
  type VariableId,
  type VariableType,
  type VariableValue,
} from '../schema.ts'

/** Node fields that hold a style id, and the field each one drives. */
export const STYLE_FIELDS = {
  fillStyleId: 'fills',
  strokeStyleId: 'strokes',
  effectStyleId: 'effects',
  textStyleId: 'style',
  gridStyleId: 'layoutGrids',
} as const

export type StyleField = keyof typeof STYLE_FIELDS

/** The style type each style field takes. */
export const STYLE_FIELD_TYPE: Record<StyleField, StyleType> = {
  fillStyleId: 'fill',
  strokeStyleId: 'fill',
  effectStyleId: 'effect',
  textStyleId: 'text',
  gridStyleId: 'grid',
}

/** Bindable node fields and the variable type they take. */
export const BINDABLE_FIELDS: Record<string, VariableType> = {
  width: 'number',
  height: 'number',
  opacity: 'number',
  cornerRadius: 'number',
  strokeWeight: 'number',
  itemSpacing: 'number',
  paddingTop: 'number',
  paddingRight: 'number',
  paddingBottom: 'number',
  paddingLeft: 'number',
  characters: 'string',
  visible: 'boolean',
}

/** The variable type a bound field takes: `fills/<i>` and `strokes/<i>` take colours. */
export function bindingType(field: string): VariableType | null {
  if (/^(fills|strokes)\/\d+$/.test(field)) return 'color'
  return BINDABLE_FIELDS[field] ?? null
}

// ---------------------------------------------------------------------------
// Lookup: local records first, then enabled libraries
// ---------------------------------------------------------------------------

export function findStyle(file: FileDoc, id: string): Style | null {
  const local = file.record('styles', id)
  if (local) return local
  for (const lib of file.records('libraries')) {
    const s = lib.styles.find((st) => st.id === id)
    if (s) return s
  }
  return null
}

export function findVariable(file: FileDoc, id: string): Variable | null {
  const local = file.record('variables', id)
  if (local) return local
  for (const lib of file.records('libraries')) {
    const v = lib.variables.find((x) => x.id === id)
    if (v) return v
  }
  return null
}

export function findCollection(file: FileDoc, id: string): VariableCollection | null {
  const local = file.record('variableCollections', id)
  if (local) return local
  for (const lib of file.records('libraries')) {
    const c = lib.variableCollections.find((x) => x.id === id)
    if (c) return c
  }
  return null
}

/** Styles of a type usable in the file, local ones first, by name. */
export function stylesOfType(file: FileDoc, type: StyleType): Array<Style & { library?: string }> {
  const byName = (a: Style, b: Style) => a.index.localeCompare(b.index) || a.name.localeCompare(b.name)
  const local = file.records('styles').filter((s) => s.type === type).sort(byName)
  const remote = file.records('libraries').flatMap((lib) => lib.styles.filter((s) => s.type === type).sort(byName).map((s) => ({ ...s, library: lib.name })))
  return [...local, ...remote]
}

/** Variables usable in the file, of a type when given. */
export function variablesOfType(file: FileDoc, type?: VariableType): Array<Variable & { library?: string }> {
  const ok = (v: Variable) => type === undefined || v.type === type
  const byIndex = (a: Variable, b: Variable) => a.index.localeCompare(b.index) || a.name.localeCompare(b.name)
  const local = file.records('variables').filter(ok).sort(byIndex)
  const remote = file.records('libraries').flatMap((lib) => lib.variables.filter(ok).sort(byIndex).map((v) => ({ ...v, library: lib.name })))
  return [...local, ...remote]
}

// ---------------------------------------------------------------------------
// Resolving
// ---------------------------------------------------------------------------

/** Modes chosen by a node and its ancestors, nearest first wins, by collection id. */
export type ModeContext = Record<string, string>

/** The value of a variable in a mode context, following aliases. */
export function resolveVariable(file: FileDoc, id: VariableId, modes: ModeContext, depth = 0): Exclude<VariableValue, { type: 'alias' }> | null {
  if (depth > 16) return null
  const variable = findVariable(file, id)
  if (!variable) return null
  const collection = findCollection(file, variable.collectionId)
  const mode = modes[variable.collectionId] ?? collection?.defaultModeId ?? Object.keys(variable.valuesByMode)[0]
  const value = variable.valuesByMode[mode] ?? (collection ? variable.valuesByMode[collection.defaultModeId] : undefined) ?? Object.values(variable.valuesByMode)[0]
  if (value === undefined) return null
  if (typeof value === 'object' && 'type' in value && value.type === 'alias') return resolveVariable(file, value.id, modes, depth + 1)
  return value as Exclude<VariableValue, { type: 'alias' }>
}

function isColor(v: unknown): v is Color {
  return typeof v === 'object' && v !== null && 'r' in v && 'g' in v && 'b' in v
}

/** Whether a node points at any style or variable. */
export function hasReferences(node: FidmaNode): boolean {
  if (node.type === 'page') return false
  const rec = node as unknown as Record<string, unknown>
  for (const field of Object.keys(STYLE_FIELDS)) if (rec[field]) return true
  return Object.keys(node.boundVariables ?? {}).length > 0
}

/** The node with its styles and bound variables applied. */
export function resolveNode(file: FileDoc, node: FidmaNode, modes: ModeContext): FidmaNode {
  if (node.type === 'page') return node
  const out = { ...node } as unknown as Record<string, unknown>
  for (const [field, target] of Object.entries(STYLE_FIELDS) as Array<[StyleField, string]>) {
    const id = out[field]
    if (typeof id !== 'string' || !(target in out)) continue
    const style = findStyle(file, id)
    if (!style || style.type !== STYLE_FIELD_TYPE[field]) continue
    if (style.type === 'fill') out[target] = style.paints
    else if (style.type === 'effect') out[target] = style.effects
    else if (style.type === 'grid') out[target] = style.grids
    else if (style.type === 'text') out[target] = { ...style.style, fills: (out.style as { fills?: Paint[] } | undefined)?.fills ?? style.style.fills }
  }
  for (const [field, variableId] of Object.entries(node.boundVariables ?? {})) {
    const value = resolveVariable(file, variableId, modes)
    if (value === null) continue
    const paint = /^(fills|strokes)\/(\d+)$/.exec(field)
    if (paint) {
      if (!isColor(value)) continue
      const list = [...((out[paint[1]] as Paint[] | undefined) ?? [])]
      const i = Number(paint[2])
      const old = list[i]
      list[i] = old && old.type === 'solid' ? { ...old, color: { ...value } } : solid(value)
      out[paint[1]] = list
      continue
    }
    const type = BINDABLE_FIELDS[field]
    if (!type || !(field in out)) continue
    if ((type === 'number' && typeof value === 'number') || (type === 'string' && typeof value === 'string') || (type === 'boolean' && typeof value === 'boolean')) {
      out[field] = value
    }
  }
  return out as unknown as FidmaNode
}

/**
 * The patch to write instead of `patch` on a node: fields driven by a style
 * or variable detach it, unless the patch sets the pointer itself.
 */
export function withDetach(node: FidmaNode | null, patch: Record<string, unknown>): Record<string, unknown> {
  if (!node || node.type === 'page') return patch
  const rec = node as unknown as Record<string, unknown>
  let out = patch
  for (const [field, target] of Object.entries(STYLE_FIELDS)) {
    if (target in patch && !(field in patch) && rec[field]) out = { ...out, [field]: null }
  }
  const bound = node.boundVariables ?? {}
  if (Object.keys(bound).length > 0 && !('boundVariables' in patch)) {
    const next = { ...bound }
    for (const key of Object.keys(bound)) {
      const base = key.split('/')[0]
      if (base in patch) delete next[key]
    }
    if (Object.keys(next).length !== Object.keys(bound).length) out = { ...out, boundVariables: next }
  }
  return out
}

/** Resolves styles and variables as nodes are read (see the module comment). Add it last. */
export class StyleLayer implements FileLayer {
  private readonly file: FileDoc
  private cache = new Map<NodeId, { input: FidmaNode; output: FidmaNode; version: number }>()
  private version = 0

  constructor(file: FileDoc) {
    this.file = file
  }

  read(id: NodeId, node: FidmaNode | null): FidmaNode | null | undefined {
    if (!node || !hasReferences(node)) return undefined
    const hit = this.cache.get(id)
    if (hit && hit.input === node && hit.version === this.version) return hit.output
    const output = resolveNode(this.file, node, this.modesFor(node))
    this.cache.set(id, { input: node, output, version: this.version })
    return output
  }

  write(id: NodeId, patch: Record<string, unknown>): Record<string, unknown> | null {
    if (isDerivedId(id)) return patch
    return withDetach(this.file.storedNode(id), patch)
  }

  /** The modes in effect for a node: its own choices over its ancestors'. */
  modesFor(node: FidmaNode): ModeContext {
    const chain: FidmaNode[] = []
    let cur: FidmaNode | null = node
    for (let guard = 0; cur && guard < 200; guard++) {
      chain.push(cur)
      const parentId: NodeId | null = cur.parentId
      cur = parentId === null ? null : (this.file.storedNode(parentId) ?? this.derivedParent(parentId))
    }
    const modes: ModeContext = {}
    for (let i = chain.length - 1; i >= 0; i--) {
      const n = chain[i]
      if (n.type !== 'page') Object.assign(modes, n.explicitVariableModes ?? {})
    }
    return modes
  }

  /** A derived parent, read without styles (its modes are all that is needed). */
  private derivedParent(id: NodeId): FidmaNode | null {
    if (!id.includes(INSTANCE_PATH_SEPARATOR)) return null
    return this.file.node(id)
  }

  changed(change: FileChange): void {
    const records = change.records.size > 0
    let modes = false
    for (const fields of change.fields.values()) if (fields.has('explicitVariableModes')) modes = true
    // A node moved into another frame may get other modes.
    const moved = change.structure && this.file.records('variableCollections').some((c) => c.modes.length > 1)
    if (!records && !modes && !moved) return
    this.version++
    // Every node that points at a style or variable may look different now.
    for (const node of this.file.nodes()) if (hasReferences(node)) change.changed.add(node.id)
  }
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

function nextIndex(items: ReadonlyArray<{ index: string }>): string {
  const last = [...items].map((i) => i.index).sort().at(-1) ?? null
  return indexBetween(last, null)
}

/** Makes a style from a node's current value of the field the style field drives. */
export function createStyleFrom(file: FileDoc, nodeId: NodeId, field: StyleField, name: string): Style | null {
  const node = file.node(nodeId)
  if (!node || node.type === 'page') return null
  const rec = node as unknown as Record<string, unknown>
  const target = STYLE_FIELDS[field]
  if (!(target in rec)) return null
  const base = { id: newNodeId(), name, description: '', index: nextIndex(file.records('styles')) }
  const value = structuredClone(rec[target])
  const type = STYLE_FIELD_TYPE[field]
  const style: Style =
    type === 'fill'
      ? { ...base, type, paints: value as Paint[] }
      : type === 'effect'
        ? { ...base, type, effects: value as never }
        : type === 'grid'
          ? { ...base, type, grids: value as never }
          : { ...base, type: 'text', style: value as never }
  file.transact(() => {
    file.putRecord('styles', style)
    file.update(nodeId, { [field]: style.id } as never)
  })
  return style
}

/** Applies a style to nodes (null detaches it and keeps what it showed). */
export function applyStyle(file: FileDoc, ids: readonly NodeId[], field: StyleField, styleId: string | null): void {
  file.transact(() => {
    for (const id of ids) {
      const node = file.node(id)
      if (!node || node.type === 'page' || !(STYLE_FIELDS[field] in node)) continue
      if (styleId === null) {
        const shown = (node as unknown as Record<string, unknown>)[STYLE_FIELDS[field]]
        file.update(id, { [field]: null, [STYLE_FIELDS[field]]: shown } as never)
      } else {
        file.update(id, { [field]: styleId } as never)
      }
    }
  })
}

/** Binds a node field to a variable (null unbinds and keeps the value shown). */
export function bindVariable(file: FileDoc, ids: readonly NodeId[], field: string, variableId: string | null): void {
  file.transact(() => {
    for (const id of ids) {
      const node = file.node(id)
      if (!node || node.type === 'page') continue
      const next = { ...(node.boundVariables ?? {}) }
      const patch: Record<string, unknown> = {}
      if (variableId === null) {
        delete next[field]
        const base = field.split('/')[0]
        patch[base] = (node as unknown as Record<string, unknown>)[base]
      } else {
        next[field] = variableId
      }
      patch.boundVariables = next
      file.update(id, patch as never)
    }
  })
}

/** Adds a collection with one mode. */
export function createCollection(file: FileDoc, name: string): VariableCollection {
  const modeId = newNodeId()
  const collection: VariableCollection = {
    id: newNodeId(),
    name,
    modes: [{ id: modeId, name: 'Mode 1' }],
    defaultModeId: modeId,
    index: nextIndex(file.records('variableCollections')),
  }
  file.putRecord('variableCollections', collection)
  return collection
}

/** Adds a mode, with each variable's value copied from the default mode. */
export function addMode(file: FileDoc, collectionId: string, name: string): string | null {
  const collection = file.record('variableCollections', collectionId)
  if (!collection) return null
  const modeId = newNodeId()
  file.transact(() => {
    file.putRecord('variableCollections', { ...collection, modes: [...collection.modes, { id: modeId, name }] })
    for (const v of file.records('variables')) {
      if (v.collectionId !== collectionId) continue
      file.putRecord('variables', { ...v, valuesByMode: { ...v.valuesByMode, [modeId]: v.valuesByMode[collection.defaultModeId] } })
    }
  })
  return modeId
}

/** Removes a mode (not the last one). */
export function removeMode(file: FileDoc, collectionId: string, modeId: string): void {
  const collection = file.record('variableCollections', collectionId)
  if (!collection || collection.modes.length <= 1) return
  const modes = collection.modes.filter((m) => m.id !== modeId)
  file.transact(() => {
    file.putRecord('variableCollections', { ...collection, modes, defaultModeId: collection.defaultModeId === modeId ? modes[0].id : collection.defaultModeId })
    for (const v of file.records('variables')) {
      if (v.collectionId !== collectionId || !(modeId in v.valuesByMode)) continue
      const values = { ...v.valuesByMode }
      delete values[modeId]
      file.putRecord('variables', { ...v, valuesByMode: values })
    }
  })
}

const DEFAULT_VALUE: Record<VariableType, VariableValue> = {
  color: { r: 0, g: 0, b: 0, a: 1 },
  number: 0,
  string: '',
  boolean: true,
}

/** Adds a variable with the same value in every mode. */
export function createVariable(file: FileDoc, collectionId: string, type: VariableType, name: string, value: VariableValue = DEFAULT_VALUE[type]): Variable | null {
  const collection = file.record('variableCollections', collectionId)
  if (!collection) return null
  const variable: Variable = {
    id: newNodeId(),
    name,
    collectionId,
    type,
    valuesByMode: Object.fromEntries(collection.modes.map((m) => [m.id, structuredClone(value)])),
    description: '',
    index: nextIndex(file.records('variables').filter((v) => v.collectionId === collectionId)),
  }
  file.putRecord('variables', variable)
  return variable
}

/** Sets a variable's value in one mode. */
export function setVariableValue(file: FileDoc, variableId: string, modeId: string, value: VariableValue): void {
  const v = file.record('variables', variableId)
  if (!v) return
  file.putRecord('variables', { ...v, valuesByMode: { ...v.valuesByMode, [modeId]: value } })
}

/** Deletes a record and the pointers to it from every stored node. */
export function deleteRecord(file: FileDoc, key: Extract<RecordKey, 'styles' | 'variables'>, id: string): void {
  file.transact(() => {
    for (const nodeId of file.storedIds()) {
      const node = file.node(nodeId)
      if (!node || node.type === 'page') continue
      const rec = node as unknown as Record<string, unknown>
      const patch: Record<string, unknown> = {}
      if (key === 'styles') {
        for (const [field, target] of Object.entries(STYLE_FIELDS)) if (rec[field] === id) Object.assign(patch, { [field]: null, [target]: rec[target] })
      } else {
        const bound = node.boundVariables ?? {}
        const keys = Object.keys(bound).filter((k) => bound[k] === id)
        if (keys.length > 0) {
          const next = { ...bound }
          for (const k of keys) {
            delete next[k]
            const base = k.split('/')[0]
            patch[base] = rec[base]
          }
          patch.boundVariables = next
        }
      }
      if (Object.keys(patch).length > 0) file.updateStored(nodeId, patch)
    }
    file.removeRecord(key, id)
  })
}

/** Deletes a collection, its variables and the bindings to them. */
export function deleteCollection(file: FileDoc, collectionId: string): void {
  file.transact(() => {
    for (const v of file.records('variables')) if (v.collectionId === collectionId) deleteRecord(file, 'variables', v.id)
    file.removeRecord('variableCollections', collectionId)
  })
}

/** Sets the mode a node (and its descendants) uses for a collection; null inherits. */
export function setMode(file: FileDoc, nodeId: NodeId, collectionId: string, modeId: string | null): void {
  const node = file.node(nodeId)
  if (!node || node.type === 'page') return
  const modes = { ...(node.explicitVariableModes ?? {}) }
  if (modeId === null) delete modes[collectionId]
  else modes[collectionId] = modeId
  file.update(nodeId, { explicitVariableModes: modes } as never)
}
