import { useState } from 'react'
import type { ListType, TextAlign, TextNode, TextStyle } from '../doc/schema.ts'
import { useEditor } from './hooks.ts'
import { useEditorState } from './store.ts'
import { listTypeAt, styleAt } from './text-edit.ts'

const FONT_FAMILIES = ['Inter', 'Roboto', 'Arial', 'Helvetica', 'Georgia', 'Times New Roman', 'Courier New', 'system-ui']

const WEIGHTS: Array<[number, string]> = [
  [100, 'Thin'],
  [200, 'Extra Light'],
  [300, 'Light'],
  [400, 'Regular'],
  [500, 'Medium'],
  [600, 'Semi Bold'],
  [700, 'Bold'],
  [800, 'Extra Bold'],
  [900, 'Black'],
]

const ALIGNS: Array<[TextAlign, string]> = [
  ['left', 'Left'],
  ['center', 'Center'],
  ['right', 'Right'],
  ['justify', 'Justify'],
]

const LISTS: Array<[ListType, string]> = [
  ['none', 'No list'],
  ['bullet', 'Bullets'],
  ['number', 'Numbers'],
]

const field = 'w-full rounded border border-slate-200 px-2 py-1 text-xs text-slate-800 focus:border-sky-500 focus:outline-none'

/** A number input that commits on Enter or blur. */
function NumberField({ label, value, onCommit, placeholder }: { label: string; value: number | null; onCommit: (v: number | null) => void; placeholder?: string }) {
  const [draft, setDraft] = useState<string | null>(null)
  const shown = draft ?? (value === null ? '' : String(Math.round(value * 100) / 100))
  const commit = () => {
    if (draft === null) return
    const trimmed = draft.trim()
    const n = Number(trimmed)
    if (trimmed === '') onCommit(null)
    else if (Number.isFinite(n)) onCommit(n)
    setDraft(null)
  }
  return (
    <label className="flex flex-col gap-1 text-[11px] text-slate-500">
      {label}
      <input
        className={field}
        inputMode="decimal"
        value={shown}
        placeholder={placeholder}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit()
          if (e.key === 'Escape') setDraft(null)
        }}
      />
    </label>
  )
}

/** Typography of a text node: applies to the selected range while editing, else to the whole text. */
export function TextPanel({ node }: { node: TextNode }) {
  const { actions, store } = useEditor()
  // Re-read the range when editing starts or stops.
  useEditorState(store, (s) => s.editingText)
  const editing = actions.textEditing()
  const range = editing?.id === node.id ? editing : null
  const at = range ? Math.max(range.start, range.end - 1) : 0
  const style: TextStyle = styleAt(node, at)
  const list = listTypeAt(node, range?.start ?? 0, range?.end ?? node.characters.length)
  const set = (patch: Partial<TextStyle>) => actions.textStyle(node.id, patch)

  return (
    <section aria-label="Text" className="flex flex-col gap-2 border-b border-slate-200 p-3">
      <h3 className="text-xs font-semibold text-slate-900">Text</h3>
      <label className="flex flex-col gap-1 text-[11px] text-slate-500">
        Font
        <select className={field} value={style.fontFamily} onChange={(e) => set({ fontFamily: e.target.value })}>
          {[...new Set([style.fontFamily, ...FONT_FAMILIES])].map((f) => (
            <option key={f} value={f}>
              {f}
            </option>
          ))}
        </select>
      </label>
      <div className="grid grid-cols-2 gap-2">
        <label className="flex flex-col gap-1 text-[11px] text-slate-500">
          Weight
          <select className={field} value={style.fontWeight} onChange={(e) => set({ fontWeight: Number(e.target.value) })}>
            {WEIGHTS.map(([w, name]) => (
              <option key={w} value={w}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <NumberField label="Size" value={style.fontSize} onCommit={(v) => v !== null && v > 0 && set({ fontSize: v })} />
        <NumberField
          label="Line height"
          value={style.lineHeight.unit === 'auto' ? null : style.lineHeight.value}
          placeholder="Auto"
          onCommit={(v) => set({ lineHeight: v === null || v <= 0 ? { unit: 'auto' } : { unit: 'px', value: v } })}
        />
        <NumberField
          label="Letter spacing %"
          value={style.letterSpacing.unit === 'percent' ? style.letterSpacing.value : (style.letterSpacing.value / style.fontSize) * 100}
          onCommit={(v) => set({ letterSpacing: { unit: 'percent', value: v ?? 0 } })}
        />
      </div>
      <div role="group" aria-label="Alignment" className="flex gap-1">
        {ALIGNS.map(([a, label]) => (
          <button
            key={a}
            type="button"
            aria-pressed={node.textAlign === a}
            onClick={() => actions.textAlign(node.id, a)}
            className={`flex-1 rounded px-1 py-1 text-[11px] ${node.textAlign === a ? 'bg-slate-200 text-slate-900' : 'text-slate-600 hover:bg-slate-100'}`}
          >
            {label}
          </button>
        ))}
      </div>
      <div role="group" aria-label="List" className="flex gap-1">
        {LISTS.map(([l, label]) => (
          <button
            key={l}
            type="button"
            aria-pressed={list === l}
            onClick={() => actions.textList(node.id, l)}
            className={`flex-1 rounded px-1 py-1 text-[11px] ${list === l ? 'bg-slate-200 text-slate-900' : 'text-slate-600 hover:bg-slate-100'}`}
          >
            {label}
          </button>
        ))}
      </div>
    </section>
  )
}
