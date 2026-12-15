import type { FileDoc } from '../doc/file.ts'
import type { Color, Style, Variable, VariableCollection, VariableType, VariableValue } from '../doc/schema.ts'
import {
  addMode,
  createCollection,
  createVariable,
  deleteCollection,
  deleteRecord,
  removeMode,
  resolveVariable,
  setVariableValue,
} from '../doc/systems/styles.ts'
import { iconButton, Section, TextField } from './fields.tsx'
import { colorToHex, cssColor, parseHex } from './properties.ts'
import { useFileChanges } from './use-doc.ts'

const button = `${iconButton} border border-slate-200`

function Swatch({ color }: { color: Color }) {
  return <span className="inline-block h-3.5 w-3.5 shrink-0 rounded-sm border border-slate-300" style={{ background: cssColor(color) }} />
}

function stylePreview(style: Style) {
  if (style.type === 'fill') {
    const first = style.paints[0]
    return first?.type === 'solid' ? <Swatch color={first.color} /> : <span className="h-3.5 w-3.5 shrink-0 rounded-sm bg-gradient-to-r from-slate-300 to-slate-500" />
  }
  if (style.type === 'text') return <span className="w-3.5 shrink-0 text-center text-[11px] font-semibold text-slate-600">Ag</span>
  if (style.type === 'effect') return <span className="h-3.5 w-3.5 shrink-0 rounded-sm bg-white shadow" />
  return <span className="w-3.5 shrink-0 text-center text-[11px] text-slate-600">#</span>
}

/** Edits the main value of a style: the colour of a fill style, the size and font of a text style. */
function StyleValue({ file, style }: { file: FileDoc; style: Style }) {
  if (style.type === 'fill' && style.paints[0]?.type === 'solid') {
    const paint = style.paints[0]
    return (
      <TextField
        label={`${style.name} color`}
        value={colorToHex(paint.color)}
        onCommit={(v) => {
          const c = parseHex(v, paint.color.a)
          if (c) file.putRecord('styles', { ...style, paints: [{ ...paint, color: c }, ...style.paints.slice(1)] })
        }}
      />
    )
  }
  if (style.type === 'text') {
    return (
      <div className="flex gap-1">
        <TextField label={`${style.name} font`} value={style.style.fontFamily} onCommit={(v) => v.trim() && file.putRecord('styles', { ...style, style: { ...style.style, fontFamily: v.trim() } })} />
        <TextField
          label={`${style.name} size`}
          value={String(style.style.fontSize)}
          onCommit={(v) => Number(v) > 0 && file.putRecord('styles', { ...style, style: { ...style.style, fontSize: Number(v) } })}
        />
      </div>
    )
  }
  return null
}

const GROUPS: Array<[Style['type'], string]> = [
  ['fill', 'Color styles'],
  ['text', 'Text styles'],
  ['effect', 'Effect styles'],
  ['grid', 'Grid styles'],
]

/** The file's styles (S-05), shown when nothing is selected: rename, edit, delete. */
export function LocalStyles({ file }: { file: FileDoc }) {
  const styles = file.records('styles').sort((a, b) => a.index.localeCompare(b.index) || a.name.localeCompare(b.name))
  if (styles.length === 0) {
    return (
      <Section title="Local styles">
        <p className="text-xs text-slate-400">Select a layer and choose “New style from selection” under Styles.</p>
      </Section>
    )
  }
  return (
    <>
      {GROUPS.map(([type, title]) => {
        const list = styles.filter((s) => s.type === type)
        if (list.length === 0) return null
        return (
          <Section key={type} title={title}>
            <ul className="flex flex-col gap-1.5">
              {list.map((s) => (
                <li key={s.id} className="flex flex-col gap-1">
                  <div className="flex items-center gap-1.5">
                    {stylePreview(s)}
                    <TextField label={`Style name ${s.name}`} value={s.name} onCommit={(v) => v.trim() && file.putRecord('styles', { ...s, name: v.trim() })} />
                    <button type="button" aria-label={`Delete style ${s.name}`} className={iconButton} onClick={() => deleteRecord(file, 'styles', s.id)}>
                      −
                    </button>
                  </div>
                  <StyleValue file={file} style={s} />
                </li>
              ))}
            </ul>
          </Section>
        )
      })}
    </>
  )
}

/** One value of a variable in one mode. */
function VariableValueInput({ file, variable, modeId, collection }: { file: FileDoc; variable: Variable; modeId: string; collection: VariableCollection }) {
  const raw = variable.valuesByMode[modeId]
  const label = `${variable.name} in ${collection.modes.find((m) => m.id === modeId)?.name ?? 'mode'}`
  const set = (v: VariableValue) => setVariableValue(file, variable.id, modeId, v)
  if (raw && typeof raw === 'object' && 'type' in raw && raw.type === 'alias') {
    const target = file.record('variables', raw.id)
    return <span className="truncate text-[11px] text-violet-700">→ {target?.name ?? 'missing'}</span>
  }
  if (variable.type === 'color') {
    const c = (resolveVariable(file, variable.id, { [collection.id]: modeId }) as Color | null) ?? { r: 0, g: 0, b: 0, a: 1 }
    return (
      <span className="flex min-w-0 items-center gap-1">
        <Swatch color={c} />
        <TextField label={label} value={colorToHex(c)} onCommit={(v) => {
          const parsed = parseHex(v, c.a)
          if (parsed) set(parsed)
        }} />
      </span>
    )
  }
  if (variable.type === 'boolean') return <input type="checkbox" aria-label={label} checked={raw === true} onChange={(e) => set(e.target.checked)} />
  if (variable.type === 'number') return <TextField label={label} value={String(raw ?? 0)} onCommit={(v) => Number.isFinite(Number(v)) && v.trim() !== '' && set(Number(v))} />
  return <TextField label={label} value={String(raw ?? '')} onCommit={set} />
}

const NEW_TYPES: Array<[VariableType, string]> = [
  ['color', 'Color'],
  ['number', 'Number'],
  ['string', 'String'],
  ['boolean', 'Boolean'],
]

/** Variable collections, their modes and variables (S-05). */
export function LocalVariables({ file }: { file: FileDoc }) {
  const collections = file.records('variableCollections').sort((a, b) => a.index.localeCompare(b.index))
  const variables = file.records('variables')
  return (
    <Section
      title="Variables"
      action={
        <button type="button" aria-label="Add collection" title="Add collection" className={iconButton} onClick={() => createCollection(file, `Collection ${collections.length + 1}`)}>
          +
        </button>
      }
    >
      {collections.length === 0 && <p className="text-xs text-slate-400">Add a collection to make variables.</p>}
      {collections.map((c) => {
        const vars = variables.filter((v) => v.collectionId === c.id).sort((a, b) => a.index.localeCompare(b.index))
        return (
          <div key={c.id} className="flex flex-col gap-1.5 rounded border border-slate-100 p-1.5">
            <div className="flex items-center gap-1">
              <TextField label={`Collection name ${c.name}`} value={c.name} onCommit={(v) => v.trim() && file.putRecord('variableCollections', { ...c, name: v.trim() })} />
              <button type="button" aria-label={`Delete collection ${c.name}`} className={iconButton} onClick={() => deleteCollection(file, c.id)}>
                −
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-1">
              {c.modes.map((m) => (
                <span key={m.id} className="flex items-center gap-0.5">
                  <span className="w-20">
                    <TextField label={`Mode name ${m.name}`} value={m.name} onCommit={(v) => v.trim() && file.putRecord('variableCollections', { ...c, modes: c.modes.map((x) => (x.id === m.id ? { ...x, name: v.trim() } : x)) })} />
                  </span>
                  {c.modes.length > 1 && (
                    <button type="button" aria-label={`Remove mode ${m.name}`} className={iconButton} onClick={() => removeMode(file, c.id, m.id)}>
                      ×
                    </button>
                  )}
                </span>
              ))}
              <button type="button" className={button} onClick={() => addMode(file, c.id, `Mode ${c.modes.length + 1}`)}>
                + Mode
              </button>
            </div>
            <ul aria-label={`Variables in ${c.name}`} className="flex flex-col gap-1">
              {vars.map((v) => (
                <li key={v.id} className="flex flex-col gap-0.5">
                  <div className="flex items-center gap-1">
                    <span className="w-12 shrink-0 text-[10px] uppercase text-slate-400">{v.type}</span>
                    <TextField label={`Variable name ${v.name}`} value={v.name} onCommit={(name) => name.trim() && file.putRecord('variables', { ...v, name: name.trim() })} />
                    <button type="button" aria-label={`Delete variable ${v.name}`} className={iconButton} onClick={() => deleteRecord(file, 'variables', v.id)}>
                      −
                    </button>
                  </div>
                  <div className="grid gap-1" style={{ gridTemplateColumns: `repeat(${c.modes.length}, minmax(0, 1fr))` }}>
                    {c.modes.map((m) => (
                      <VariableValueInput key={m.id} file={file} variable={v} modeId={m.id} collection={c} />
                    ))}
                  </div>
                </li>
              ))}
            </ul>
            <div className="flex flex-wrap gap-1">
              {NEW_TYPES.map(([type, label]) => (
                <button key={type} type="button" className={button} onClick={() => createVariable(file, c.id, type, `${label.toLowerCase()}-${vars.length + 1}`)}>
                  + {label}
                </button>
              ))}
            </div>
          </div>
        )
      })}
    </Section>
  )
}

/** What the design tab shows with nothing selected: the file's styles and variables. */
export function LocalStylesPanel({ file }: { file: FileDoc }) {
  useFileChanges(file)
  return (
    <div className="text-slate-700">
      <LocalStyles file={file} />
      <LocalVariables file={file} />
    </div>
  )
}

