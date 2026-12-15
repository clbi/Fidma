import type { BooleanOperation } from '../canvas'
import { useEditor } from './hooks.ts'

const OPS: Array<[BooleanOperation, string]> = [
  ['union', 'Union'],
  ['subtract', 'Subtract'],
  ['intersect', 'Intersect'],
  ['exclude', 'Exclude'],
]

const button = 'rounded border border-slate-200 px-2 py-1 text-[11px] text-slate-700 hover:bg-slate-100 disabled:opacity-40'

/** Boolean operations and flatten for the selected shapes (E-06). */
export function PathPanel({ count }: { count: number }) {
  const { actions } = useEditor()
  return (
    <section aria-label="Path" className="flex flex-col gap-2 border-b border-slate-200 p-3">
      <h3 className="text-xs font-semibold text-slate-900">Path</h3>
      <div role="group" aria-label="Boolean operations" className="grid grid-cols-2 gap-1">
        {OPS.map(([op, label]) => (
          <button key={op} type="button" className={button} disabled={count < 2} onClick={() => actions.boolean(op)}>
            {label}
          </button>
        ))}
      </div>
      <button type="button" className={button} onClick={() => actions.flatten()}>
        Flatten
      </button>
    </section>
  )
}
