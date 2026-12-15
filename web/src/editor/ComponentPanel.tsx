import type { FileDoc } from '../doc/file.ts'
import { isDerivedId, type FidmaNode } from '../doc/schema.ts'
import { hasOverrides, resetOverrides, sourceOf } from '../doc/systems/components.ts'
import { combineAsVariants, addVariant, setOf } from '../doc/systems/variants.ts'
import { InstanceProperties, PropertyBindings, PropertyDefinitions, VariantSection } from './ComponentProperties.tsx'
import { useEditor } from './hooks.ts'
import { iconButton, Section, TextField } from './fields.tsx'

const button = `${iconButton} border border-slate-200`

/** The name of the component an instance shows, from this file or a library. */
function componentName(file: FileDoc, componentId: string, fileId: string | null): string {
  if (fileId === null) {
    const set = setOf(file, componentId)
    const main = file.node(componentId)
    if (!main) return 'Missing component'
    return set ? `${set.name} (${main.name})` : main.name
  }
  const lib = file.record('libraries', fileId)
  const main = lib?.nodes.find((n) => n.id === componentId)
  return main ? `${main.name} (${lib!.name})` : 'Missing component'
}

/**
 * Component and instance commands for one selected layer (S-01): a main
 * component's description, and for instances and the layers inside them,
 * go to main component, detach and reset overrides.
 */
export function ComponentPanel({ file, node }: { file: FileDoc; node: FidmaNode }) {
  const { actions } = useEditor()
  const derived = isDerivedId(node.id)
  if (node.type === 'component-set') return <VariantSection file={file} node={node} />
  if (node.type === 'component') {
    const inSet = setOf(file, node.id) !== null
    return (
      <>
        <Section title="Component">
          <TextField label="Description" value={node.description} placeholder="Description" onCommit={(v) => file.update<'component'>(node.id, { description: v })} />
          <div className="flex flex-wrap gap-1">
            <button type="button" className={button} onClick={() => actions.insertInstance(node.id, null)}>
              Create instance
            </button>
            {!inSet && (
              <button type="button" className={button} onClick={() => actions.reveal([addVariantSet(file, node.id) ?? node.id])}>
                Add variant
              </button>
            )}
          </div>
          {!inSet && <PropertyDefinitions file={file} ownerId={node.id} />}
        </Section>
        {inSet && <VariantSection file={file} node={node} />}
      </>
    )
  }
  if (node.type === 'instance') {
    const local = node.componentFileId === null && file.node(node.componentId) !== null
    return (
      <Section title="Instance">
        <p className="text-xs text-slate-600">
          Of <span className="font-medium text-slate-900">{componentName(file, node.componentId, node.componentFileId)}</span>
        </p>
        <div className="flex flex-wrap gap-1">
          <button type="button" className={button} disabled={!local} onClick={() => actions.reveal([node.componentId])}>
            Go to main component
          </button>
          {!derived && (
            <button type="button" className={button} onClick={() => actions.detachInstance()}>
              Detach
            </button>
          )}
          <button type="button" className={button} disabled={!hasOverrides(file, node.id)} onClick={() => resetOverrides(file, node.id)}>
            Reset overrides
          </button>
        </div>
        <InstanceProperties file={file} node={node} />
      </Section>
    )
  }
  if (!derived) return <PropertyBindings file={file} node={node} />
  const source = sourceOf(node.id)
  return (
    <Section title="In instance">
      <div className="flex flex-wrap gap-1">
        <button type="button" className={button} disabled={!file.has(source)} onClick={() => actions.reveal([source])}>
          Go to main component
        </button>
        <button type="button" className={button} disabled={!hasOverrides(file, node.id)} onClick={() => resetOverrides(file, node.id)}>
          Reset overrides
        </button>
      </div>
    </Section>
  )
}

/** Turns a single component into a set with a second variant. Returns the set id. */
function addVariantSet(file: FileDoc, componentId: string): string | null {
  return file.transact(() => {
    const setId = combineAsVariants(file, [componentId])
    if (setId) addVariant(file, componentId)
    return setId
  })
}

/** For several selected components: combine them as variants of one set. */
export function CombineVariants({ file, ids }: { file: FileDoc; ids: readonly string[] }) {
  const { actions } = useEditor()
  const nodes = ids.map((id) => file.node(id))
  if (nodes.length < 2 || !nodes.every((n) => n?.type === 'component' && !isDerivedId(n.id) && setOf(file, n.id) === null)) return null
  return (
    <Section title="Components">
      <div>
        <button
          type="button"
          className={button}
          onClick={() => {
            const setId = combineAsVariants(file, ids)
            if (setId) actions.reveal([setId])
          }}
        >
          Combine as variants
        </button>
      </div>
    </Section>
  )
}
