import type { FileDoc, NodePatch } from '../../doc/file.ts'
import type {
  NodeId,
  OverlayPosition,
  PrototypeAction,
  PrototypeDevice,
  PrototypeTransition,
  Reaction,
  SceneNode,
  TransitionDirection,
  TransitionEasing,
  TransitionType,
} from '../../doc/schema.ts'
import { field, iconButton, NumberField, Section, TextField } from '../../editor/fields.tsx'
import { useFileChanges } from '../../editor/use-doc.ts'
import { changeActionType, flowsOf, newReaction, screenOf, screensOf, setFlows, setReactions, setStartingFrame, type Screen } from './edit.ts'

const TRIGGERS: [Reaction['trigger'], string][] = [
  ['click', 'On click'],
  ['hover', 'While hovering'],
]
const ACTIONS: [PrototypeAction['type'], string][] = [
  ['navigate', 'Navigate to'],
  ['overlay', 'Open overlay'],
  ['close-overlay', 'Close overlay'],
  ['back', 'Back'],
]
const TRANSITIONS: [TransitionType, string][] = [
  ['instant', 'Instant'],
  ['dissolve', 'Dissolve'],
  ['slide-in', 'Slide in'],
  ['push', 'Push'],
]
const DIRECTIONS: [TransitionDirection, string][] = [
  ['left', '← Left'],
  ['right', '→ Right'],
  ['up', '↑ Up'],
  ['down', '↓ Down'],
]
const EASINGS: [TransitionEasing, string][] = [
  ['ease-out', 'Ease out'],
  ['ease-in', 'Ease in'],
  ['ease-in-out', 'Ease in and out'],
  ['linear', 'Linear'],
]
const POSITIONS: [OverlayPosition, string][] = [
  ['center', 'Center'],
  ['top', 'Top'],
  ['bottom', 'Bottom'],
  ['left', 'Left'],
  ['right', 'Right'],
]
const DEVICES: [PrototypeDevice, string][] = [
  ['none', 'No device'],
  ['phone', 'Phone'],
  ['tablet', 'Tablet'],
  ['desktop', 'Desktop'],
]

function Select<T extends string>({ label, value, options, onChange, disabled }: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void; disabled?: boolean }) {
  return (
    <select aria-label={label} className={field} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value as T)}>
      {options.map(([v, text]) => (
        <option key={v} value={v}>
          {text}
        </option>
      ))}
    </select>
  )
}

function TransitionFields({ label, transition, onChange }: { label: string; transition: PrototypeTransition; onChange: (t: PrototypeTransition) => void }) {
  const animated = transition.type !== 'instant'
  const moves = transition.type === 'slide-in' || transition.type === 'push'
  return (
    <div className="grid grid-cols-2 gap-1">
      <Select label={`${label} animation`} value={transition.type} options={TRANSITIONS} onChange={(type) => onChange({ ...transition, type })} />
      <Select label={`${label} direction`} value={transition.direction} options={DIRECTIONS} disabled={!moves} onChange={(direction) => onChange({ ...transition, direction })} />
      {animated && (
        <>
          <Select label={`${label} easing`} value={transition.easing} options={EASINGS} onChange={(easing) => onChange({ ...transition, easing })} />
          <NumberField
            label={`${label} duration ms`}
            hideLabel
            value={transition.durationMs}
            onCommit={(n) => n !== null && onChange({ ...transition, durationMs: Math.min(10_000, Math.max(0, Math.round(n))) })}
          />
        </>
      )}
    </div>
  )
}

function ReactionEditor({ reaction, index, screens, own, onChange, onRemove }: { reaction: Reaction; index: number; screens: Screen[]; own: NodeId | null; onChange: (r: Reaction) => void; onRemove: () => void }) {
  const label = `Interaction ${index + 1}`
  const { action } = reaction
  const targets = screens.filter((s) => s.id !== own)
  const fallback = targets[0]?.id ?? null
  const setAction = (a: PrototypeAction) => onChange({ ...reaction, action: a })
  return (
    <div role="group" aria-label={label} className="flex flex-col gap-1 rounded border border-slate-200 p-2">
      <div className="flex items-center gap-1">
        <Select label={`${label} trigger`} value={reaction.trigger} options={TRIGGERS} onChange={(trigger) => onChange({ ...reaction, trigger })} />
        <button type="button" aria-label={`Remove interaction ${index + 1}`} className={iconButton} onClick={onRemove}>
          −
        </button>
      </div>
      <Select label={`${label} action`} value={action.type} options={ACTIONS} onChange={(type) => setAction(changeActionType(action, type, fallback))} />
      {(action.type === 'navigate' || action.type === 'overlay') && (
        <>
          <select
            aria-label={`${label} destination`}
            className={field}
            value={action.destinationId}
            onChange={(e) => setAction({ ...action, destinationId: e.target.value })}
          >
            {!screens.some((s) => s.id === action.destinationId) && <option value={action.destinationId}>Missing frame</option>}
            {targets.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          {action.type === 'overlay' && (
            <>
              <Select label={`${label} position`} value={action.position} options={POSITIONS} onChange={(position) => setAction({ ...action, position })} />
              <label className="flex items-center gap-1 text-[11px] text-slate-600">
                <input type="checkbox" checked={action.closeOnOutsideClick} onChange={(e) => setAction({ ...action, closeOnOutsideClick: e.target.checked })} />
                Close when clicking outside
              </label>
              <label className="flex items-center gap-1 text-[11px] text-slate-600">
                <input type="checkbox" checked={action.background} onChange={(e) => setAction({ ...action, background: e.target.checked })} />
                Dim the background
              </label>
            </>
          )}
          <TransitionFields label={label} transition={action.transition} onChange={(transition) => setAction({ ...action, transition })} />
        </>
      )}
    </div>
  )
}

function FlowsSection({ file, pageId, screens }: { file: FileDoc; pageId: NodeId; screens: Screen[] }) {
  const flows = flowsOf(file, pageId)
  const page = file.node(pageId)
  const device = page?.type === 'page' ? page.prototypeDevice : 'none'
  const unused = screens.find((s) => !flows.some((f) => f.startNodeId === s.id))
  return (
    <>
      <Section
        title="Flows"
        action={
          <button type="button" aria-label="Add flow" title="Add flow" className={iconButton} disabled={!unused} onClick={() => unused && setStartingFrame(file, pageId, unused.id, true)}>
            +
          </button>
        }
      >
        {flows.length === 0 && <p className="text-[11px] text-slate-400">{screens.length > 0 ? 'Presenting starts on the top frame. Add a flow to choose.' : 'Add frames to make a prototype.'}</p>}
        {flows.map((flow, i) => (
          <div key={flow.id} role="group" aria-label={`Flow ${i + 1}`} className="flex flex-col gap-1">
            <div className="flex items-center gap-1">
              <TextField label={`Flow ${i + 1} name`} value={flow.name} onCommit={(name) => setFlows(file, pageId, flows.map((f) => (f.id === flow.id ? { ...f, name: name.trim() || f.name } : f)))} />
              <button type="button" aria-label={`Remove flow ${i + 1}`} className={iconButton} onClick={() => setFlows(file, pageId, flows.filter((f) => f.id !== flow.id))}>
                −
              </button>
            </div>
            <select
              aria-label={`Flow ${i + 1} starting frame`}
              className={field}
              value={flow.startNodeId}
              onChange={(e) => setFlows(file, pageId, flows.map((f) => (f.id === flow.id ? { ...f, startNodeId: e.target.value } : f)))}
            >
              {!screens.some((s) => s.id === flow.startNodeId) && <option value={flow.startNodeId}>Missing frame</option>}
              {screens.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
        ))}
      </Section>
      <Section title="Device">
        <Select label="Prototype device" value={device} options={DEVICES} onChange={(d) => file.update(pageId, { prototypeDevice: d } as NodePatch<'page'>)} />
      </Section>
    </>
  )
}

/**
 * The prototype tab (O-03). With one layer selected: its interactions, and
 * for a top-level frame whether it starts a flow. With nothing selected:
 * the page's flows and the device to present in.
 */
export function PrototypePanel({ file, ids, pageId, readOnly = false }: { file: FileDoc; ids: readonly NodeId[]; pageId: NodeId; readOnly?: boolean }) {
  useFileChanges(file)
  const screens = screensOf(file, pageId)
  const nodes = ids.map((id) => file.node(id)).filter((n): n is SceneNode => !!n && n.type !== 'page')
  const node = nodes.length === 1 ? nodes[0] : null
  let body
  if (nodes.length === 0) body = <FlowsSection file={file} pageId={pageId} screens={screens} />
  else if (!node) body = <p className="p-3 text-slate-400">Select one layer to add interactions</p>
  else {
    const own = screenOf(file, pageId, node.id)
    const isScreen = own === node.id && screens.some((s) => s.id === node.id)
    const starts = flowsOf(file, pageId).some((f) => f.startNodeId === node.id)
    const set = (next: Reaction[]) => setReactions(file, node.id, next)
    body = (
      <>
        {isScreen && (
          <Section title="Starting frame">
            <label className="flex items-center gap-1 text-xs text-slate-700">
              <input type="checkbox" checked={starts} onChange={(e) => setStartingFrame(file, pageId, node.id, e.target.checked)} />
              Start a flow here
            </label>
          </Section>
        )}
        <Section
          title="Interactions"
          action={
            <button type="button" aria-label="Add interaction" title="Add interaction" className={iconButton} onClick={() => set([...node.reactions, newReaction(file, pageId, node.id)])}>
              +
            </button>
          }
        >
          {node.reactions.length === 0 && <p className="text-[11px] text-slate-400">Click + to link this layer to another frame.</p>}
          {node.reactions.map((r, i) => (
            <ReactionEditor
              key={i}
              reaction={r}
              index={i}
              screens={screens}
              own={own}
              onChange={(next) => set(node.reactions.map((old, j) => (j === i ? next : old)))}
              onRemove={() => set(node.reactions.filter((_, j) => j !== i))}
            />
          ))}
        </Section>
      </>
    )
  }
  return (
    <fieldset disabled={readOnly} className="m-0 min-w-0 border-0 p-0 text-slate-700">
      {body}
    </fieldset>
  )
}
