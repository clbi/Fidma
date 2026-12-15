import type { FileDoc } from '../doc/file.ts'
import type { Color, FidmaNode, LayoutGrid, SceneNode, VariableType } from '../doc/schema.ts'
import {
  applyStyle,
  bindVariable,
  bindingType,
  createStyleFrom,
  findCollection,
  findVariable,
  setMode,
  STYLE_FIELDS,
  STYLE_FIELD_TYPE,
  stylesOfType,
  variablesOfType,
  type StyleField,
} from '../doc/systems/styles.ts'
import { field, iconButton, NumberField, Section } from './fields.tsx'
import { colorToHex, common, MIXED, parseHex } from './properties.ts'

const NEW = '__new__'
const STYLE_ROWS: Array<[StyleField, string]> = [
  ['fillStyleId', 'Fill'],
  ['strokeStyleId', 'Stroke'],
  ['effectStyleId', 'Effects'],
  ['textStyleId', 'Text'],
  ['gridStyleId', 'Grid'],
]

const scene = (nodes: readonly FidmaNode[]) => nodes.filter((n): n is SceneNode => n.type !== 'page')
const has = (n: SceneNode, key: string) => key in n

/** Shared styles of the selection (S-05): pick, detach, or make one from the selection. */
export function StylesSection({ file, nodes: all }: { file: FileDoc; nodes: readonly FidmaNode[] }) {
  const nodes = scene(all)
  if (nodes.length === 0) return null
  const rows = STYLE_ROWS.filter(([f]) => nodes.every((n) => has(n, f) && has(n, STYLE_FIELDS[f])))
  return (
    <Section title="Styles">
      {rows.map(([f, label]) => {
        const v = common(nodes, (n) => (n as unknown as Record<string, string | null>)[f])
        const styles = stylesOfType(file, STYLE_FIELD_TYPE[f])
        const value = v === MIXED ? MIXED.toString() : (v ?? '')
        return (
          <label key={f} className="flex items-center gap-2 text-[11px] text-slate-500">
            <span className="w-14 shrink-0">{label}</span>
            <select
              aria-label={`${label} style`}
              className={field}
              value={value}
              onChange={(e) => {
                const next = e.target.value
                if (next === NEW) {
                  const count = file.records('styles').filter((s) => s.type === STYLE_FIELD_TYPE[f]).length
                  const style = createStyleFrom(file, nodes[0].id, f, `${label} ${count + 1}`)
                  if (style && nodes.length > 1) applyStyle(file, nodes.slice(1).map((n) => n.id), f, style.id)
                } else {
                  applyStyle(file, nodes.map((n) => n.id), f, next || null)
                }
              }}
            >
              {v === MIXED && <option value={MIXED.toString()}>Mixed</option>}
              <option value="">None</option>
              {styles.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                  {s.library ? ` (${s.library})` : ''}
                </option>
              ))}
              <option value={NEW}>New style from selection</option>
            </select>
          </label>
        )
      })}
    </Section>
  )
}

const BIND_ROWS: Array<[string, string]> = [
  ['fills/0', 'Fill color'],
  ['strokes/0', 'Stroke color'],
  ['width', 'Width'],
  ['height', 'Height'],
  ['opacity', 'Opacity'],
  ['cornerRadius', 'Radius'],
  ['strokeWeight', 'Stroke width'],
  ['itemSpacing', 'Gap'],
  ['paddingTop', 'Padding top'],
  ['paddingRight', 'Padding right'],
  ['paddingBottom', 'Padding bottom'],
  ['paddingLeft', 'Padding left'],
  ['characters', 'Text'],
  ['visible', 'Visible'],
]

/** Variables bound to fields of the selection, and variable modes of frames (S-05). */
export function VariablesSection({ file, nodes: all }: { file: FileDoc; nodes: readonly FidmaNode[] }) {
  const nodes = scene(all)
  const variables = variablesOfType(file)
  if (nodes.length === 0 || variables.length === 0) return null
  const rows = BIND_ROWS.filter(([f]) => nodes.every((n) => has(n, f.split('/')[0]) && !(f === 'itemSpacing' || f.startsWith('padding') ? !('layoutMode' in n) || n.layoutMode === 'none' : false)))
  const collections = new Map<string, NonNullable<ReturnType<typeof findCollection>>>()
  for (const v of variables) {
    const c = findCollection(file, v.collectionId)
    if (c && c.modes.length > 1) collections.set(c.id, c)
  }
  const frames = nodes.filter((n) => 'layoutMode' in n)
  return (
    <Section title="Variables">
      {rows.map(([f, label]) => {
        const type = bindingType(f) as VariableType
        const options = variables.filter((v) => v.type === type)
        if (options.length === 0) return null
        const v = common(nodes, (n) => (n as SceneNode).boundVariables?.[f] ?? '')
        return (
          <label key={f} className="flex items-center gap-2 text-[11px] text-slate-500">
            <span className="w-20 shrink-0">{label}</span>
            <select
              aria-label={`${label} variable`}
              className={field}
              value={v === MIXED ? MIXED.toString() : (v ?? '')}
              onChange={(e) => bindVariable(file, nodes.map((n) => n.id), f, e.target.value || null)}
            >
              {v === MIXED && <option value={MIXED.toString()}>Mixed</option>}
              <option value="">None</option>
              {options.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                  {o.library ? ` (${o.library})` : ''}
                </option>
              ))}
            </select>
          </label>
        )
      })}
      {frames.length === nodes.length &&
        [...collections.values()].map((c) => {
          const v = common(frames, (n) => (n as SceneNode).explicitVariableModes?.[c.id] ?? '')
          return (
            <label key={c.id} className="flex items-center gap-2 text-[11px] text-slate-500">
              <span className="w-20 shrink-0 truncate">{c.name} mode</span>
              <select
                aria-label={`${c.name} mode`}
                className={field}
                value={v === MIXED ? '' : (v ?? '')}
                onChange={(e) => file.transact(() => frames.forEach((n) => setMode(file, n.id, c.id, e.target.value || null)))}
              >
                <option value="">Auto (inherit)</option>
                {c.modes.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </label>
          )
        })}
    </Section>
  )
}

const GRID_COLOR: Color = { r: 1, g: 0, b: 0, a: 0.1 }

/** A new grid: twelve columns, or an 8 px grid. */
export function newGrid(pattern: LayoutGrid['pattern']): LayoutGrid {
  return pattern === 'grid'
    ? { pattern, sectionSize: 8, count: 0, gutterSize: 0, offset: 0, alignment: 'stretch', color: GRID_COLOR, visible: true }
    : { pattern, sectionSize: 60, count: pattern === 'columns' ? 12 : 4, gutterSize: 20, offset: 20, alignment: 'stretch', color: GRID_COLOR, visible: true }
}

/** Layout grids of one frame (S-05 grid styles use them). */
export function LayoutGridSection({ file, nodes }: { file: FileDoc; nodes: readonly FidmaNode[] }) {
  const node = nodes.length === 1 ? nodes[0] : null
  if (!node || node.type === 'page' || !('layoutGrids' in node)) return null
  const grids = node.layoutGrids
  const write = (next: LayoutGrid[]) => file.update<'frame'>(node.id, { layoutGrids: next })
  const set = (i: number, patch: Partial<LayoutGrid>) => write(grids.map((g, j) => (j === i ? { ...g, ...patch } : g)))
  return (
    <Section
      title="Layout grid"
      action={
        <button type="button" aria-label="Add layout grid" className={iconButton} onClick={() => write([...grids, newGrid('columns')])}>
          +
        </button>
      }
    >
      {grids.map((g, i) => (
        <div key={i} className="flex flex-col gap-1 rounded border border-slate-100 p-1.5">
          <div className="flex items-center gap-1">
            <select aria-label="Grid pattern" className={field} value={g.pattern} onChange={(e) => set(i, newGrid(e.target.value as LayoutGrid['pattern']))}>
              <option value="columns">Columns</option>
              <option value="rows">Rows</option>
              <option value="grid">Grid</option>
            </select>
            <input
              aria-label="Grid color"
              className={`${field} w-20`}
              defaultValue={colorToHex(g.color)}
              onBlur={(e) => {
                const c = parseHex(e.target.value, g.color.a)
                if (c) set(i, { color: c })
              }}
            />
            <button type="button" aria-label={g.visible ? 'Hide grid' : 'Show grid'} className={iconButton} onClick={() => set(i, { visible: !g.visible })}>
              {g.visible ? '👁' : '–'}
            </button>
            <button type="button" aria-label="Remove grid" className={iconButton} onClick={() => write(grids.filter((_, j) => j !== i))}>
              −
            </button>
          </div>
          {g.pattern === 'grid' ? (
            <NumberField label="Size" value={g.sectionSize} onCommit={(v) => v !== null && v > 0 && set(i, { sectionSize: v })} />
          ) : (
            <div className="grid grid-cols-3 gap-1">
              <NumberField label="Count" value={g.count} onCommit={(v) => v !== null && v > 0 && set(i, { count: Math.round(v) })} />
              <NumberField label="Gutter" value={g.gutterSize} onCommit={(v) => v !== null && set(i, { gutterSize: Math.max(0, v) })} />
              <NumberField label="Margin" value={g.offset} onCommit={(v) => v !== null && set(i, { offset: Math.max(0, v) })} />
            </div>
          )}
        </div>
      ))}
    </Section>
  )
}

/** The name of the variable a field is bound to, for labels. */
export function boundName(file: FileDoc, node: FidmaNode, field: string): string | null {
  if (node.type === 'page') return null
  const id = node.boundVariables?.[field]
  return id ? (findVariable(file, id)?.name ?? null) : null
}
