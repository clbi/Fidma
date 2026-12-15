import { useState } from 'react'
import type { FileDoc, NodePatch } from '../doc/file.ts'
import type { BlendMode, CornerRadii, Effect, FidmaNode, ImagePaint, ImageScaleMode, NodeId, Paint, StrokeAlign } from '../doc/schema.ts'
import { imagePaint } from './place-image.ts'
import { useEditor } from './hooks.ts'
import { field, iconButton, NumberField, Section, TextField } from './fields.tsx'
import {
  allHave,
  changeEffectType,
  colorToHex,
  common,
  cssColor,
  field as read,
  MIXED,
  NEW_FILL_COLOR,
  NEW_STROKE_COLOR,
  newEffect,
  paintLabel,
  parseHex,
  solidPaint,
  type Alignment,
  type Mixed,
  type PlacementField,
} from './properties.ts'
import { AutoLayoutPanel } from './AutoLayoutPanel.tsx'
import { CombineVariants, ComponentPanel } from './ComponentPanel.tsx'
import { ConstraintsPanel } from './ConstraintsPanel.tsx'
import { PathPanel } from './PathPanel.tsx'
import { LayoutGridSection, StylesSection, VariablesSection } from './StylesPanel.tsx'
import { TextPanel } from './TextPanel.tsx'
import { useFileChanges } from './use-doc.ts'

/** The selected nodes, re-read when the file changes. */
function useNodes(file: FileDoc, ids: readonly NodeId[]): FidmaNode[] {
  useFileChanges(file)
  return ids.map((id) => file.node(id)).filter((n): n is FidmaNode => n !== undefined && n !== null && n.type !== 'page')
}

/** Writes a patch, computed per node, to every node in one transaction. */
function write(file: FileDoc, nodes: readonly FidmaNode[], patch: (node: FidmaNode) => object | null) {
  file.transact(() => {
    for (const node of nodes) {
      const p = patch(node)
      if (p) file.update(node.id, p as NodePatch<'rectangle'>)
    }
  })
}

const num = (v: Mixed<unknown> | undefined): number | null => (typeof v === 'number' ? v : null)
const placeholder = (v: Mixed<unknown> | undefined) => (v === MIXED ? 'Mixed' : undefined)

/** The design tab for the selection (E-09). */
export function DesignPanel({ file, ids }: { file: FileDoc; ids: readonly NodeId[] }) {
  const nodes = useNodes(file, ids)
  if (nodes.length === 0) return <p className="p-3 text-slate-400">Select a layer to see its properties</p>
  const text = nodes.length === 1 && nodes[0].type === 'text' ? nodes[0] : null
  return (
    <div className="text-slate-700">
      <AlignSection count={nodes.length} />
      {nodes.length === 1 && <ComponentPanel file={file} node={nodes[0]} />}
      <CombineVariants file={file} ids={ids} />
      <LayoutSection file={file} nodes={nodes} />
      <AutoLayoutPanel file={file} nodes={nodes} />
      <ConstraintsPanel file={file} nodes={nodes} />
      <LayerSection file={file} nodes={nodes} />
      {text && <TextPanel node={text} />}
      <PaintsSection file={file} nodes={nodes} kind="fills" />
      <PaintsSection file={file} nodes={nodes} kind="strokes" />
      <EffectsSection file={file} nodes={nodes} />
      <StylesSection file={file} nodes={nodes} />
      <VariablesSection file={file} nodes={nodes} />
      <LayoutGridSection file={file} nodes={nodes} />
      {!text && <PathPanel count={nodes.length} />}
    </div>
  )
}

const ALIGNS: Array<[Alignment, string, string]> = [
  ['left', '⇤', 'Align left'],
  ['center', '↔', 'Align horizontal centers'],
  ['right', '⇥', 'Align right'],
  ['top', '⤒', 'Align top'],
  ['middle', '↕', 'Align vertical centers'],
  ['bottom', '⤓', 'Align bottom'],
]

function AlignSection({ count }: { count: number }) {
  const { actions } = useEditor()
  return (
    <div role="group" aria-label="Align" className="flex items-center gap-0.5 border-b border-slate-200 px-2 py-1.5">
      {ALIGNS.map(([a, icon, label]) => (
        <button key={a} type="button" title={label} aria-label={label} className={iconButton} onClick={() => actions.align(a)}>
          {icon}
        </button>
      ))}
      <span className="mx-1 h-4 w-px bg-slate-200" />
      <button type="button" title="Distribute horizontal spacing" aria-label="Distribute horizontal spacing" className={iconButton} disabled={count < 3} onClick={() => actions.distribute('horizontal')}>
        ⋯
      </button>
      <button type="button" title="Distribute vertical spacing" aria-label="Distribute vertical spacing" className={iconButton} disabled={count < 3} onClick={() => actions.distribute('vertical')}>
        ⋮
      </button>
    </div>
  )
}

function LayoutSection({ file, nodes }: { file: FileDoc; nodes: FidmaNode[] }) {
  const { actions } = useEditor()
  const [keepRatio, setKeepRatio] = useState(false)
  const value = (key: PlacementField) => common(nodes, read(key))
  const placement = (key: PlacementField, label: string) => {
    const v = value(key)
    return (
      <NumberField
        label={label}
        value={num(v)}
        placeholder={placeholder(v)}
        onCommit={(n) => n !== null && actions.setPlacement(key, n, { keepRatio })}
      />
    )
  }
  return (
    <Section title="Layout">
      <div className="grid grid-cols-2 gap-2">
        {placement('x', 'X')}
        {placement('y', 'Y')}
        {placement('width', 'W')}
        {placement('height', 'H')}
        {placement('rotation', 'Rotation')}
        <label className="flex items-end gap-1 pb-1 text-[11px] text-slate-500">
          <input type="checkbox" checked={keepRatio} onChange={(e) => setKeepRatio(e.target.checked)} />
          Keep ratio
        </label>
      </div>
      {allHave(nodes, 'cornerRadius') && <CornerRadius file={file} nodes={nodes} />}
    </Section>
  )
}

function CornerRadius({ file, nodes }: { file: FileDoc; nodes: FidmaNode[] }) {
  const radius = common(nodes, read('cornerRadius')) as Mixed<number | CornerRadii> | undefined
  const perCorner = Array.isArray(radius)
  const set = (r: number | CornerRadii) => write(file, nodes, () => ({ cornerRadius: r }))
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-end gap-2">
        <div className="flex-1">
          <NumberField
            label="Corner radius"
            value={typeof radius === 'number' ? radius : null}
            placeholder={radius === MIXED || perCorner ? 'Mixed' : undefined}
            onCommit={(n) => n !== null && set(Math.max(0, n))}
          />
        </div>
        <button
          type="button"
          aria-pressed={perCorner}
          title="Independent corners"
          aria-label="Independent corners"
          className={`${iconButton} ${perCorner ? 'bg-slate-200' : ''}`}
          onClick={() => {
            if (perCorner) set(radius[0])
            else {
              const r = typeof radius === 'number' ? radius : 0
              set([r, r, r, r])
            }
          }}
        >
          ⌜⌟
        </button>
      </div>
      {perCorner && (
        <div className="grid grid-cols-4 gap-1">
          {(['Top left', 'Top right', 'Bottom right', 'Bottom left'] as const).map((label, i) => (
            <NumberField
              key={label}
              label={label}
              hideLabel
              title={label}
              value={radius[i]}
              onCommit={(n) => {
                if (n === null) return
                const next = [...radius] as CornerRadii
                next[i] = Math.max(0, n)
                set(next)
              }}
            />
          ))}
        </div>
      )}
    </div>
  )
}

const BLEND_MODES: BlendMode[] = [
  'normal',
  'darken',
  'multiply',
  'color-burn',
  'lighten',
  'screen',
  'color-dodge',
  'overlay',
  'soft-light',
  'hard-light',
  'difference',
  'exclusion',
  'hue',
  'saturation',
  'color',
  'luminosity',
]

const titleCase = (s: string) => s.replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase())

function LayerSection({ file, nodes }: { file: FileDoc; nodes: FidmaNode[] }) {
  const opacity = common(nodes, read('opacity'))
  const blend = common(nodes, read('blendMode'))
  return (
    <Section title="Layer">
      <div className="grid grid-cols-2 gap-2">
        <label className="flex flex-col gap-1 text-[11px] text-slate-500">
          Blend
          <select
            className={field}
            value={typeof blend === 'string' ? blend : ''}
            onChange={(e) => write(file, nodes, () => ({ blendMode: e.target.value }))}
          >
            {blend === MIXED && <option value="">Mixed</option>}
            {BLEND_MODES.map((m) => (
              <option key={m} value={m}>
                {titleCase(m)}
              </option>
            ))}
          </select>
        </label>
        <NumberField
          label="Opacity %"
          value={typeof opacity === 'number' ? opacity * 100 : null}
          placeholder={placeholder(opacity)}
          onCommit={(n) => n !== null && write(file, nodes, () => ({ opacity: Math.min(100, Math.max(0, n)) / 100 }))}
        />
      </div>
    </Section>
  )
}

const STROKE_ALIGNS: StrokeAlign[] = ['inside', 'center', 'outside']

function PaintsSection({ file, nodes, kind }: { file: FileDoc; nodes: FidmaNode[]; kind: 'fills' | 'strokes' }) {
  const { actions } = useEditor()
  if (!allHave(nodes, kind)) return null
  const paints = common(nodes, read(kind)) as Mixed<Paint[]> | undefined
  const title = kind === 'fills' ? 'Fill' : 'Stroke'
  const setPaints = (next: Paint[]) => write(file, nodes, () => ({ [kind]: next }))
  const add = () => {
    const color = kind === 'fills' ? NEW_FILL_COLOR : NEW_STROKE_COLOR
    setPaints(paints === MIXED || !paints ? [solidPaint(color)] : [...paints, solidPaint(color)])
  }
  const list = Array.isArray(paints) ? paints : []
  const addImage = async () => {
    const hash = await actions.chooseImage()
    if (hash) setPaints([...list, imagePaint(hash)])
  }
  return (
    <Section
      title={title}
      action={
        <div className="flex">
          {kind === 'fills' && (
            <button type="button" aria-label="Add image fill" title="Add image fill" className={iconButton} onClick={() => void addImage()}>
              ▨
            </button>
          )}
          <button type="button" aria-label={`Add ${title.toLowerCase()}`} title={`Add ${title.toLowerCase()}`} className={iconButton} onClick={add}>
            +
          </button>
        </div>
      }
    >
      {paints === MIXED && <p className="text-[11px] text-slate-400">Mixed — click + to replace</p>}
      {/* The top paint is listed first, as it is drawn last. */}
      {list
        .map((paint, i) => ({ paint, i }))
        .reverse()
        .map(({ paint, i }) => (
          <PaintRow
            key={i}
            label={`${title} ${i + 1}`}
            paint={paint}
            onChange={(p) => setPaints(list.map((old, j) => (j === i ? p : old)))}
            onRemove={() => setPaints(list.filter((_, j) => j !== i))}
          />
        ))}
      {kind === 'strokes' && list.length > 0 && <StrokeOptions file={file} nodes={nodes} />}
    </Section>
  )
}

function PaintRow({ label, paint, onChange, onRemove }: { label: string; paint: Paint; onChange: (p: Paint) => void; onRemove: () => void }) {
  return (
    <div role="group" aria-label={label} className={`flex items-center gap-1 ${paint.visible ? '' : 'opacity-50'}`}>
      {paint.type === 'solid' ? (
        <input
          type="color"
          aria-label={`${label} colour`}
          className="h-6 w-6 shrink-0 cursor-pointer rounded border border-slate-200 p-0"
          value={`#${colorToHex(paint.color).toLowerCase()}`}
          onChange={(e) => {
            const c = parseHex(e.target.value, paint.color.a)
            if (c) onChange({ ...paint, color: c })
          }}
        />
      ) : (
        <span className="h-6 w-6 shrink-0 rounded border border-slate-200 bg-gradient-to-br from-slate-300 to-slate-600" />
      )}
      <div className="min-w-0 flex-1">
        {paint.type === 'solid' ? (
          <TextField
            label={`${label} hex`}
            value={colorToHex(paint.color)}
            onCommit={(v) => {
              const c = parseHex(v, paint.color.a)
              if (c) onChange({ ...paint, color: c })
            }}
          />
        ) : paint.type === 'image' ? (
          <ImagePaintControls label={label} paint={paint} onChange={onChange} />
        ) : (
          <span className="px-1 text-xs">{paintLabel(paint)}</span>
        )}
      </div>
      <div className="w-14 shrink-0">
        <NumberField
          label={`${label} opacity %`}
          hideLabel
          value={paint.opacity * 100}
          onCommit={(n) => n !== null && onChange({ ...paint, opacity: Math.min(100, Math.max(0, n)) / 100 })}
        />
      </div>
      <button
        type="button"
        aria-label={paint.visible ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
        aria-pressed={!paint.visible}
        className={iconButton}
        onClick={() => onChange({ ...paint, visible: !paint.visible })}
      >
        {paint.visible ? '👁' : '–'}
      </button>
      <button type="button" aria-label={`Remove ${label.toLowerCase()}`} className={iconButton} onClick={onRemove}>
        −
      </button>
    </div>
  )
}

const SCALE_MODES: Array<[ImageScaleMode, string]> = [
  ['fill', 'Fill'],
  ['fit', 'Fit'],
  ['crop', 'Crop'],
  ['tile', 'Tile'],
]

function ImagePaintControls({ label, paint, onChange }: { label: string; paint: ImagePaint; onChange: (p: Paint) => void }) {
  const { actions } = useEditor()
  return (
    <div className="flex gap-1">
      <select
        aria-label={`${label} scale mode`}
        className={field}
        value={paint.scaleMode}
        onChange={(e) => onChange({ ...paint, scaleMode: e.target.value as ImageScaleMode })}
      >
        {SCALE_MODES.map(([m, name]) => (
          <option key={m} value={m}>
            {name}
          </option>
        ))}
      </select>
      <button
        type="button"
        aria-label={`Replace ${label.toLowerCase()} image`}
        title="Replace image"
        className={iconButton}
        onClick={() =>
          void actions.chooseImage().then((hash) => {
            if (hash) onChange({ ...paint, assetHash: hash })
          })
        }
      >
        ⇄
      </button>
    </div>
  )
}

function StrokeOptions({ file, nodes }: { file: FileDoc; nodes: FidmaNode[] }) {
  const weight = common(nodes, read('strokeWeight'))
  const align = common(nodes, read('strokeAlign'))
  const dashes = common(nodes, read('strokeDashes')) as Mixed<number[]> | undefined
  return (
    <div className="grid grid-cols-3 gap-2">
      <NumberField
        label="Weight"
        value={num(weight)}
        placeholder={placeholder(weight)}
        onCommit={(n) => n !== null && write(file, nodes, () => ({ strokeWeight: Math.max(0, n) }))}
      />
      <label className="flex flex-col gap-1 text-[11px] text-slate-500">
        Position
        <select className={field} value={typeof align === 'string' ? align : ''} onChange={(e) => write(file, nodes, () => ({ strokeAlign: e.target.value }))}>
          {align === MIXED && <option value="">Mixed</option>}
          {STROKE_ALIGNS.map((a) => (
            <option key={a} value={a}>
              {titleCase(a)}
            </option>
          ))}
        </select>
      </label>
      <NumberField
        label="Dash"
        value={Array.isArray(dashes) ? (dashes[0] ?? 0) : null}
        placeholder={placeholder(dashes)}
        onCommit={(n) => n !== null && write(file, nodes, () => ({ strokeDashes: n > 0 ? [n, n] : [] }))}
      />
    </div>
  )
}

const EFFECT_TYPES: Array<[Effect['type'], string]> = [
  ['drop-shadow', 'Drop shadow'],
  ['inner-shadow', 'Inner shadow'],
  ['layer-blur', 'Layer blur'],
  ['background-blur', 'Background blur'],
]

function EffectsSection({ file, nodes }: { file: FileDoc; nodes: FidmaNode[] }) {
  if (!allHave(nodes, 'effects')) return null
  const effects = common(nodes, read('effects')) as Mixed<Effect[]> | undefined
  const list = Array.isArray(effects) ? effects : []
  const set = (next: Effect[]) => write(file, nodes, () => ({ effects: next }))
  const change = (i: number, e: Effect) => set(list.map((old, j) => (j === i ? e : old)))
  return (
    <Section
      title="Effects"
      action={
        <button
          type="button"
          aria-label="Add effect"
          title="Add effect"
          className={iconButton}
          onClick={() => set(effects === MIXED ? [newEffect('drop-shadow')] : [...list, newEffect('drop-shadow')])}
        >
          +
        </button>
      }
    >
      {effects === MIXED && <p className="text-[11px] text-slate-400">Mixed — click + to replace</p>}
      {list.map((effect, i) => (
        <div key={i} role="group" aria-label={`Effect ${i + 1}`} className={`flex flex-col gap-1 ${effect.visible ? '' : 'opacity-50'}`}>
          <div className="flex items-center gap-1">
            <select
              aria-label={`Effect ${i + 1} type`}
              className={field}
              value={effect.type}
              onChange={(e) => change(i, changeEffectType(effect, e.target.value as Effect['type']))}
            >
              {EFFECT_TYPES.map(([t, label]) => (
                <option key={t} value={t}>
                  {label}
                </option>
              ))}
            </select>
            <button
              type="button"
              aria-label={effect.visible ? `Hide effect ${i + 1}` : `Show effect ${i + 1}`}
              aria-pressed={!effect.visible}
              className={iconButton}
              onClick={() => change(i, { ...effect, visible: !effect.visible })}
            >
              {effect.visible ? '👁' : '–'}
            </button>
            <button type="button" aria-label={`Remove effect ${i + 1}`} className={iconButton} onClick={() => set(list.filter((_, j) => j !== i))}>
              −
            </button>
          </div>
          {effect.type === 'drop-shadow' || effect.type === 'inner-shadow' ? (
            <div className="grid grid-cols-4 gap-1">
              <NumberField label="X" value={effect.offset.x} onCommit={(n) => n !== null && change(i, { ...effect, offset: { ...effect.offset, x: n } })} />
              <NumberField label="Y" value={effect.offset.y} onCommit={(n) => n !== null && change(i, { ...effect, offset: { ...effect.offset, y: n } })} />
              <NumberField label="Blur" value={effect.radius} onCommit={(n) => n !== null && change(i, { ...effect, radius: Math.max(0, n) })} />
              <NumberField label="Spread" value={effect.spread} onCommit={(n) => n !== null && change(i, { ...effect, spread: n })} />
              <div className="col-span-4 flex items-center gap-1">
                <span className="h-5 w-5 shrink-0 rounded border border-slate-200" style={{ background: cssColor(effect.color) }} />
                <div className="flex-1">
                  <TextField
                    label={`Effect ${i + 1} colour`}
                    value={colorToHex(effect.color)}
                    onCommit={(v) => {
                      const c = parseHex(v, effect.color.a)
                      if (c) change(i, { ...effect, color: c })
                    }}
                  />
                </div>
                <div className="w-14">
                  <NumberField
                    label={`Effect ${i + 1} opacity %`}
                    hideLabel
                    value={effect.color.a * 100}
                    onCommit={(n) => n !== null && change(i, { ...effect, color: { ...effect.color, a: Math.min(100, Math.max(0, n)) / 100 } })}
                  />
                </div>
              </div>
            </div>
          ) : (
            <NumberField label="Blur" value={effect.radius} onCommit={(n) => n !== null && change(i, { ...effect, radius: Math.max(0, n) })} />
          )}
        </div>
      ))}
    </Section>
  )
}
