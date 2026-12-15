import type { FileDoc } from '../doc/file.ts'
import type { ComponentPropertyDefinition, ComponentPropertyReferences, ComponentPropertyType, FidmaNode, InstanceNode, NodeId } from '../doc/schema.ts'
import { listComponents } from '../doc/systems/components.ts'
import {
  addVariant,
  bindProperty,
  componentAround,
  defineProperty,
  instanceVariant,
  newPropertyName,
  propertiesOf,
  propertyOwner,
  removeProperty,
  renameProperty,
  setInstanceProperty,
  setInstanceVariant,
  setOf,
  setVariantValue,
  swapComponent,
  syncVariantDefinitions,
  variantsOf,
} from '../doc/systems/variants.ts'
import { field, iconButton, Section, TextField } from './fields.tsx'

const button = `${iconButton} border border-slate-200`
const TYPE_LABEL: Record<ComponentPropertyType, string> = {
  boolean: 'Boolean',
  text: 'Text',
  'instance-swap': 'Instance swap',
  variant: 'Variant',
}

function ComponentSelect({ file, value, onChange, label }: { file: FileDoc; value: string; onChange: (id: string) => void; label: string }) {
  const components = listComponents(file)
  return (
    <select aria-label={label} className={field} value={value} onChange={(e) => onChange(e.target.value)}>
      {!components.some((c) => c.id === value) && <option value={value}>Missing component</option>}
      {components.map((c) => (
        <option key={c.id} value={c.id}>
          {c.name}
        </option>
      ))}
    </select>
  )
}

/** Edits a value of a property: a checkbox, a text, a component, or a variant option. */
function ValueInput({
  file,
  name,
  def,
  value,
  onChange,
}: {
  file: FileDoc
  name: string
  def: ComponentPropertyDefinition
  value: string | boolean
  onChange: (v: string | boolean) => void
}) {
  if (def.type === 'boolean') {
    return <input type="checkbox" aria-label={name} checked={value === true} onChange={(e) => onChange(e.target.checked)} />
  }
  if (def.type === 'text') return <TextField label={name} value={String(value)} onCommit={onChange} />
  if (def.type === 'instance-swap') return <ComponentSelect file={file} label={name} value={String(value)} onChange={onChange} />
  return (
    <select aria-label={name} className={field} value={String(value)} onChange={(e) => onChange(e.target.value)}>
      {(def.variantOptions ?? []).map((o) => (
        <option key={o} value={o}>
          {o}
        </option>
      ))}
    </select>
  )
}

/**
 * The property definitions of a component or component set (S-02): rename,
 * defaults, remove, and add boolean, text, instance-swap and variant
 * properties.
 */
export function PropertyDefinitions({ file, ownerId }: { file: FileDoc; ownerId: NodeId }) {
  const owner = file.node(ownerId)
  if (owner?.type !== 'component' && owner?.type !== 'component-set') return null
  const defs = owner.componentPropertyDefinitions
  const add = (type: ComponentPropertyType) => {
    const name = newPropertyName(defs, type)
    if (type === 'variant') {
      // A new variant property starts with one value on every variant.
      file.transact(() => {
        for (const v of variantsOf(file, ownerId)) setVariantValue(file, v.id, name, 'Default')
        syncVariantDefinitions(file, ownerId)
      })
      return
    }
    const firstComponent = listComponents(file).find((c) => c.id !== ownerId && !file.isAncestor(ownerId, c.id))
    const defaultValue = type === 'boolean' ? true : type === 'text' ? 'Text' : (firstComponent?.id ?? '')
    defineProperty(file, ownerId, name, { type, defaultValue })
  }
  return (
    <div className="flex flex-col gap-2">
      <ul aria-label="Properties" className="flex flex-col gap-2">
        {Object.entries(defs).map(([name, def]) => (
          <li key={name} className="flex flex-col gap-1 rounded border border-slate-100 p-1.5">
            <div className="flex items-center gap-1">
              <TextField label={`Property name ${name}`} value={name} onCommit={(to) => renameProperty(file, ownerId, name, to.trim())} />
              <span className="shrink-0 text-[10px] text-slate-400">{TYPE_LABEL[def.type]}</span>
              <button type="button" aria-label={`Remove property ${name}`} className={iconButton} onClick={() => removeProperty(file, ownerId, name)}>
                −
              </button>
            </div>
            <label className="flex items-center gap-2 text-[11px] text-slate-500">
              <span className="shrink-0">Default</span>
              <ValueInput file={file} name={`Default of ${name}`} def={def} value={def.defaultValue} onChange={(v) => defineProperty(file, ownerId, name, { ...def, defaultValue: v })} />
            </label>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-1">
        {owner.type === 'component-set' && (
          <button type="button" className={button} onClick={() => add('variant')}>
            + Variant property
          </button>
        )}
        <button type="button" className={button} onClick={() => add('boolean')}>
          + Boolean
        </button>
        <button type="button" className={button} onClick={() => add('text')}>
          + Text
        </button>
        <button type="button" className={button} onClick={() => add('instance-swap')}>
          + Instance swap
        </button>
      </div>
    </div>
  )
}

/** A component set, or a variant in one: values of this variant, add variant, the set's properties. */
export function VariantSection({ file, node }: { file: FileDoc; node: FidmaNode }) {
  const set = node.type === 'component-set' ? node : node.type === 'component' ? setOf(file, node.id) : null
  if (!set) return null
  const variant = node.type === 'component' ? node : null
  const variantDefs = Object.entries(set.componentPropertyDefinitions).filter(([, d]) => d.type === 'variant')
  const source = variant ?? variantsOf(file, set.id).at(-1)
  return (
    <Section title={variant ? 'Variant' : 'Component set'}>
      {variant &&
        variantDefs.map(([name]) => (
          <label key={name} className="flex items-center gap-2 text-[11px] text-slate-500">
            <span className="w-20 shrink-0 truncate">{name}</span>
            <TextField label={`Variant value ${name}`} value={variant.variantProperties?.[name] ?? ''} onCommit={(v) => setVariantValue(file, variant.id, name, v.trim())} />
          </label>
        ))}
      {source && (
        <div>
          <button type="button" className={button} onClick={() => addVariant(file, source.id)}>
            + Add variant
          </button>
        </div>
      )}
      <PropertyDefinitions file={file} ownerId={set.id} />
    </Section>
  )
}

/** Variant pickers, property values and swap for an instance (stored or nested). */
export function InstanceProperties({ file, node }: { file: FileDoc; node: InstanceNode }) {
  const variant = instanceVariant(file, node)
  const defs = propertiesOf(file, node.componentId)
  const values = { ...node.componentProperties }
  const others = Object.entries(defs).filter(([, d]) => d.type !== 'variant')
  return (
    <div className="flex flex-col gap-1.5">
      {variant &&
        Object.entries(variant.set.componentPropertyDefinitions)
          .filter(([, d]) => d.type === 'variant')
          .map(([name, def]) => (
            <label key={name} className="flex items-center gap-2 text-[11px] text-slate-500">
              <span className="w-20 shrink-0 truncate">{name}</span>
              <ValueInput file={file} name={name} def={def} value={variant.values[name] ?? ''} onChange={(v) => setInstanceVariant(file, node.id, name, String(v))} />
            </label>
          ))}
      {others.map(([name, def]) => (
        <label key={name} className="flex items-center gap-2 text-[11px] text-slate-500">
          <span className="w-20 shrink-0 truncate">{name}</span>
          <ValueInput file={file} name={name} def={def} value={values[name] ?? def.defaultValue} onChange={(v) => setInstanceProperty(file, node.id, name, v)} />
        </label>
      ))}
      {node.componentFileId === null && (
        <label className="flex items-center gap-2 text-[11px] text-slate-500">
          <span className="w-20 shrink-0">Swap</span>
          <ComponentSelect file={file} label="Swap instance" value={node.componentId} onChange={(id) => swapComponent(file, node.id, id)} />
        </label>
      )}
    </div>
  )
}

const BINDINGS: Array<[keyof ComponentPropertyReferences, ComponentPropertyType, string]> = [
  ['visible', 'boolean', 'Visible'],
  ['characters', 'text', 'Text'],
  ['mainComponent', 'instance-swap', 'Instance'],
]

/** For a layer inside a main component: which properties drive its visibility, text or nested component. */
export function PropertyBindings({ file, node }: { file: FileDoc; node: FidmaNode }) {
  if (node.type === 'page' || node.type === 'component') return null
  const component = componentAround(file, node.id)
  if (!component) return null
  const owner = propertyOwner(file, component.id)
  if (!owner) return null
  const defs = propertiesOf(file, component.id)
  const rows = BINDINGS.filter(([fieldName]) => fieldName === 'visible' || (fieldName === 'characters' && node.type === 'text') || (fieldName === 'mainComponent' && node.type === 'instance'))
  return (
    <Section title="Component properties">
      {rows.map(([fieldName, type, label]) => {
        const options = Object.entries(defs).filter(([, d]) => d.type === type)
        const current = node.componentPropertyReferences?.[fieldName] ?? ''
        return (
          <label key={fieldName} className="flex items-center gap-2 text-[11px] text-slate-500">
            <span className="w-16 shrink-0">{label}</span>
            <select
              aria-label={`${label} property`}
              className={field}
              value={current}
              onChange={(e) => {
                const value = e.target.value
                if (value === '+') {
                  const name = newPropertyName(owner.componentPropertyDefinitions, type)
                  const live = file.node(node.id)
                  const defaultValue =
                    type === 'boolean' ? node.visible : type === 'text' && live?.type === 'text' ? live.characters : live?.type === 'instance' ? live.componentId : ''
                  file.transact(() => {
                    defineProperty(file, owner.id, name, { type, defaultValue })
                    bindProperty(file, node.id, fieldName, name)
                  })
                } else {
                  bindProperty(file, node.id, fieldName, value || null)
                }
              }}
            >
              <option value="">None</option>
              {options.map(([name]) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
              <option value="+">New property…</option>
            </select>
          </label>
        )
      })}
    </Section>
  )
}
