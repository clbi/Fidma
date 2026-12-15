import type { FileDoc } from '../doc/file.ts'
import type { ConstraintType, FidmaNode, SceneNode } from '../doc/schema.ts'
import { followsConstraints, hasConstrainedChildren } from '../doc/systems/constraints.ts'
import { field, Section } from './fields.tsx'
import { common, MIXED } from './properties.ts'

const HORIZONTAL: Array<[ConstraintType, string]> = [
  ['min', 'Left'],
  ['max', 'Right'],
  ['stretch', 'Left and right'],
  ['center', 'Center'],
  ['scale', 'Scale'],
]
const VERTICAL: Array<[ConstraintType, string]> = [
  ['min', 'Top'],
  ['max', 'Bottom'],
  ['stretch', 'Top and bottom'],
  ['center', 'Center'],
  ['scale', 'Scale'],
]

/** Constraints of layers inside frames (S-04): how they follow when the frame is resized. */
export function ConstraintsPanel({ file, nodes }: { file: FileDoc; nodes: readonly FidmaNode[] }) {
  const scene = nodes.filter((n): n is SceneNode => n.type !== 'page')
  const applies =
    scene.length === nodes.length &&
    scene.length > 0 &&
    scene.every((n) => {
      const parent = file.node(file.parentOf(n.id) ?? '')
      return parent && parent.type !== 'page' && parent.type !== 'group' && hasConstrainedChildren(parent) && followsConstraints(parent, n)
    })
  if (!applies) return null
  const select = (key: 'horizontal' | 'vertical', label: string, options: Array<[ConstraintType, string]>) => {
    const v = common(scene, (n) => (n as SceneNode).constraints[key])
    return (
      <label className="flex min-w-0 flex-col gap-1 text-[11px] text-slate-500">
        <span>{label}</span>
        <select
          aria-label={`${label} constraint`}
          className={field}
          value={v === MIXED || v === undefined ? '' : v}
          onChange={(e) =>
            file.transact(() => {
              for (const n of scene) {
                file.update<'rectangle'>(n.id, { constraints: { ...n.constraints, [key]: e.target.value as ConstraintType } })
              }
            })
          }
        >
          {(v === MIXED || v === undefined) && <option value="">Mixed</option>}
          {options.map(([value, text]) => (
            <option key={value} value={value}>
              {text}
            </option>
          ))}
        </select>
      </label>
    )
  }
  return (
    <Section title="Constraints">
      <div className="grid grid-cols-2 gap-2">
        {select('horizontal', 'Horizontal', HORIZONTAL)}
        {select('vertical', 'Vertical', VERTICAL)}
      </div>
    </Section>
  )
}
