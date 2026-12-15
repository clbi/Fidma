import type { FileDoc } from '../doc/file.ts'
import type { FidmaNode, LayoutAlign, LayoutCounterAlign, LayoutMode, LayoutSizing, SceneNode } from '../doc/schema.ts'
import { isAutoLayout } from '../doc/systems/layout.ts'
import { useEditor } from './hooks.ts'
import { field, iconButton, NumberField, Section } from './fields.tsx'
import { common, MIXED } from './properties.ts'

type Scene = SceneNode
const isScene = (n: FidmaNode): n is Scene => n.type !== 'page'
const hasLayout = (n: Scene) => 'layoutMode' in n

/** Writes one patch to every node, as one step. */
function writeAll(file: FileDoc, nodes: readonly Scene[], patch: (n: Scene) => Record<string, unknown> | null) {
  file.transact(() => {
    for (const n of nodes) {
      const p = patch(n)
      if (p) file.update(n.id, p as never)
    }
  })
}

const num = (v: unknown) => (typeof v === 'number' ? v : null)

const ALIGN_MAIN: Array<[LayoutAlign, string]> = [
  ['min', 'Start'],
  ['center', 'Center'],
  ['max', 'End'],
  ['space-between', 'Space between'],
]
const ALIGN_CROSS: Array<[LayoutCounterAlign, string]> = [
  ['min', 'Start'],
  ['center', 'Center'],
  ['max', 'End'],
]

/**
 * Auto layout for the selection (S-03): turn it on, direction, wrap, gap,
 * padding and alignment for frames; fixed, hug or fill sizing and absolute
 * position for layers in auto layout frames.
 */
export function AutoLayoutPanel({ file, nodes: all }: { file: FileDoc; nodes: readonly FidmaNode[] }) {
  const { actions } = useEditor()
  const nodes = all.filter(isScene)
  if (nodes.length === 0) return null
  const containers = nodes.filter(hasLayout)
  const parents = nodes.map((n) => file.node(file.parentOf(n.id) ?? ''))
  const inAutoLayout = parents.every((p) => isAutoLayout(p))
  const frames = containers.length === nodes.length ? containers : []
  const laidOut = frames.length > 0 && frames.every((f) => isAutoLayout(f))
  const first = frames[0] as (Scene & { layoutMode: LayoutMode; layoutWrap: boolean }) | undefined
  const value = (key: string) => common(frames, (n) => (n as unknown as Record<string, unknown>)[key])
  const set = (patch: Record<string, unknown>) => writeAll(file, frames, () => patch)

  const sizing = (axis: 'Horizontal' | 'Vertical') => {
    const key = `layoutSizing${axis}` as const
    const v = common(nodes, (n) => (n as Scene)[key])
    const canHug = nodes.every((n) => isAutoLayout(n) || n.type === 'text')
    return (
      <label className="flex min-w-0 flex-col gap-1 text-[11px] text-slate-500">
        <span>{axis === 'Horizontal' ? 'Width' : 'Height'}</span>
        <select
          aria-label={`${axis === 'Horizontal' ? 'Width' : 'Height'} sizing`}
          className={field}
          value={v === MIXED || v === undefined ? '' : v}
          onChange={(e) => {
            const sizingValue = e.target.value as LayoutSizing
            writeAll(file, nodes, (n) => {
              const patch: Record<string, unknown> = { [key]: sizingValue }
              // Text hugs by growing with its content.
              if (n.type === 'text' && axis === 'Horizontal') patch.autoResize = sizingValue === 'hug' ? 'width' : 'height'
              if (n.type === 'text' && axis === 'Vertical' && sizingValue === 'hug' && n.autoResize === 'none') patch.autoResize = 'height'
              return patch
            })
          }}
        >
          {(v === MIXED || v === undefined) && <option value="">Mixed</option>}
          <option value="fixed">Fixed</option>
          {canHug && <option value="hug">Hug contents</option>}
          {inAutoLayout && <option value="fill">Fill container</option>}
        </select>
      </label>
    )
  }

  const showSizing = laidOut || inAutoLayout
  if (frames.length === 0 && !inAutoLayout) return null

  return (
    <Section
      title="Auto layout"
      action={
        frames.length > 0 &&
        (laidOut ? (
          <button type="button" aria-label="Remove auto layout" title="Remove auto layout" className={iconButton} onClick={() => set({ layoutMode: 'none' })}>
            −
          </button>
        ) : (
          <button type="button" aria-label="Add auto layout" title="Add auto layout (Shift+A)" className={iconButton} onClick={() => actions.addAutoLayout()}>
            +
          </button>
        ))
      }
    >
      {laidOut && first && (
        <>
          <div role="group" aria-label="Direction" className="flex items-center gap-1">
            {(
              [
                ['vertical', '↓', 'Vertical'],
                ['horizontal', '→', 'Horizontal'],
              ] as const
            ).map(([mode, icon, label]) => (
              <button
                key={mode}
                type="button"
                title={label}
                aria-label={label}
                aria-pressed={value('layoutMode') === mode}
                className={`${iconButton} ${value('layoutMode') === mode ? 'bg-slate-200' : ''}`}
                onClick={() => set({ layoutMode: mode })}
              >
                {icon}
              </button>
            ))}
            <button
              type="button"
              title="Wrap"
              aria-label="Wrap"
              aria-pressed={value('layoutWrap') === true}
              disabled={value('layoutMode') !== 'horizontal'}
              className={`${iconButton} ${value('layoutWrap') === true ? 'bg-slate-200' : ''}`}
              onClick={() => set({ layoutWrap: value('layoutWrap') !== true })}
            >
              ↩
            </button>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <NumberField label="Gap" value={num(value('itemSpacing'))} placeholder={value('itemSpacing') === MIXED ? 'Mixed' : undefined} onCommit={(v) => v !== null && set({ itemSpacing: Math.max(0, v) })} />
            {value('layoutWrap') === true && (
              <NumberField label="Row gap" value={num(value('counterAxisSpacing'))} onCommit={(v) => v !== null && set({ counterAxisSpacing: Math.max(0, v) })} />
            )}
          </div>
          <div className="grid grid-cols-4 gap-1">
            {(['Top', 'Right', 'Bottom', 'Left'] as const).map((side) => (
              <NumberField
                key={side}
                label={side}
                title={`Padding ${side.toLowerCase()}`}
                value={num(value(`padding${side}`))}
                placeholder={value(`padding${side}`) === MIXED ? '–' : undefined}
                onCommit={(v) => v !== null && set({ [`padding${side}`]: Math.max(0, v) })}
              />
            ))}
          </div>
          <div className="grid grid-cols-2 gap-2">
            <label className="flex flex-col gap-1 text-[11px] text-slate-500">
              <span>Align along</span>
              <select aria-label="Align along" className={field} value={String(value('primaryAxisAlignItems'))} onChange={(e) => set({ primaryAxisAlignItems: e.target.value })}>
                {ALIGN_MAIN.map(([v, label]) => (
                  <option key={v} value={v}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-[11px] text-slate-500">
              <span>Align across</span>
              <select aria-label="Align across" className={field} value={String(value('counterAxisAlignItems'))} onChange={(e) => set({ counterAxisAlignItems: e.target.value })}>
                {ALIGN_CROSS.map(([v, label]) => (
                  <option key={v} value={v}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </>
      )}
      {showSizing && (
        <div className="grid grid-cols-2 gap-2">
          {sizing('Horizontal')}
          {sizing('Vertical')}
        </div>
      )}
      {inAutoLayout && (
        <label className="flex items-center gap-2 text-[11px] text-slate-600">
          <input
            type="checkbox"
            checked={nodes.every((n) => n.layoutPositioning === 'absolute')}
            onChange={(e) => writeAll(file, nodes, () => ({ layoutPositioning: e.target.checked ? 'absolute' : 'auto' }))}
          />
          Absolute position
        </label>
      )}
    </Section>
  )
}
