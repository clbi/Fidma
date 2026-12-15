import type { FileDoc } from '../doc/file.ts'
import { listComponents } from '../doc/systems/components.ts'
import { setOf, variantsOf } from '../doc/systems/variants.ts'
import { useEditor } from './hooks.ts'
import { useFileChanges } from './use-doc.ts'

/** Components of the file; a click places an instance (S-01). */
export function AssetsPanel({ file }: { file: FileDoc }) {
  useFileChanges(file)
  const { actions } = useEditor()
  // A component set shows once and places its first variant.
  const components = listComponents(file).flatMap((c) => {
    const set = setOf(file, c.id)
    if (!set) return [{ id: c.id, name: c.name, description: c.description }]
    return variantsOf(file, set.id)[0]?.id === c.id ? [{ id: c.id, name: set.name, description: set.description }] : []
  })
  return (
    <div className="min-h-0 flex-1 overflow-auto pb-2">
      <h3 className="px-3 pt-3 text-[11px] font-semibold uppercase tracking-wide text-slate-500">Components</h3>
      {components.length === 0 ? (
        <p className="px-3 pt-1 text-xs text-slate-400">Make a component with ⌥⌘K (Ctrl+Alt+K)</p>
      ) : (
        <ul aria-label="Components" className="mt-1">
          {components.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                title={c.description || 'Insert an instance'}
                onClick={() => actions.insertInstance(c.id, null)}
                className="flex w-full items-center gap-2 px-3 py-1 text-left text-slate-700 hover:bg-slate-100"
              >
                <span className="text-violet-600">❖</span>
                <span className="truncate">{c.name}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
