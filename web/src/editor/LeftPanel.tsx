import { useEffect, useRef, useState, type DragEvent } from 'react'
import type { FileDoc } from '../doc/file.ts'
import { CONTAINER_TYPES, type NodeId } from '../doc/schema.ts'
import { AssetsPanel } from './AssetsPanel.tsx'
import { useEditor } from './hooks.ts'
import {
  ancestorsToExpand,
  canDrop,
  dropPosition,
  dropTarget,
  layerLabel,
  layerRows,
  toggleFlag,
  type DropPosition,
  type LayerRow,
} from './layers.ts'
import type { Selection } from './selection.ts'
import { useFileChanges, useSelection } from './use-doc.ts'

// Pages and the layers tree (E-08).
export function LeftPanel({
  file,
  selection,
  serverFileId,
  readOnly = false,
}: {
  file: FileDoc | null
  selection: Selection
  /** The file on the server, for team libraries (S-06). */
  serverFileId?: string
  readOnly?: boolean
}) {
  useFileChanges(file)
  const [tab, setTab] = useState<'layers' | 'assets'>('layers')
  const pages = file?.pages() ?? []
  return (
    <aside aria-label="Layers" className="flex w-60 shrink-0 flex-col border-r border-slate-200 bg-white text-sm">
      <section className="border-b border-slate-200 p-3">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Pages</h2>
        <ul className="mt-2">
          {pages.map((page, i) => (
            <li key={page.id} className={i === 0 ? 'font-medium text-slate-900' : 'text-slate-500'}>
              {page.name}
            </li>
          ))}
        </ul>
      </section>
      <section className="flex min-h-0 flex-1 flex-col">
        <div role="tablist" aria-label="Left panel" className="flex gap-3 px-3 pt-3">
          {(['layers', 'assets'] as const).map((t) => (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={tab === t}
              onClick={() => setTab(t)}
              className={`text-xs font-semibold uppercase tracking-wide ${tab === t ? 'text-slate-900' : 'text-slate-400 hover:text-slate-600'}`}
            >
              {t === 'layers' ? 'Layers' : 'Assets'}
            </button>
          ))}
        </div>
        {tab === 'assets' && file ? (
          <AssetsPanel file={file} serverFileId={serverFileId} readOnly={readOnly} />
        ) : file && pages[0] ? (
          <LayerTree file={file} pageId={pages[0].id} selection={selection} />
        ) : (
          <p className="px-3 pt-2 text-slate-400">No layers yet</p>
        )}
      </section>
    </aside>
  )
}

const TYPE_ICONS: Record<string, string> = {
  frame: '#',
  group: '▣',
  rectangle: '□',
  ellipse: '○',
  line: '╱',
  polygon: '△',
  star: '☆',
  vector: '✎',
  text: 'T',
  image: '▨',
  component: '❖',
  'component-set': '❖',
  instance: '◇',
}

interface DropHint {
  id: NodeId
  position: DropPosition
}

function LayerTree({ file, pageId, selection }: { file: FileDoc; pageId: NodeId; selection: Selection }) {
  const { actions } = useEditor()
  const selected = useSelection(selection)
  const [expanded, setExpanded] = useState<ReadonlySet<NodeId>>(() => new Set())
  const [renaming, setRenaming] = useState<NodeId | null>(null)
  const [hint, setHint] = useState<DropHint | null>(null)
  const [dragging, setDragging] = useState<NodeId[] | null>(null)
  const [anchor, setAnchor] = useState<NodeId | null>(null)
  const list = useRef<HTMLUListElement>(null)

  // Expand to the selection, and bring it into view.
  useEffect(
    () =>
      selection.subscribe(() => {
        const open = ancestorsToExpand(file, selection.list)
        if (open.length > 0) {
          setExpanded((prev) => (open.every((id) => prev.has(id)) ? prev : new Set([...prev, ...open])))
        }
      }),
    [file, selection],
  )
  useEffect(() => {
    const first = selected[0]
    if (!first) return
    const el = list.current?.querySelector(`[data-layer="${CSS.escape(first)}"]`)
    el?.scrollIntoView?.({ block: 'nearest' })
  }, [selected, expanded])

  const rows = layerRows(file, pageId, expanded)
  const selectedSet = new Set(selected)

  const toggleOpen = (id: NodeId) =>
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const click = (row: LayerRow, e: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }) => {
    if (e.metaKey || e.ctrlKey) {
      selection.toggle(row.id)
    } else if (e.shiftKey && anchor) {
      const a = rows.findIndex((r) => r.id === anchor)
      const b = rows.findIndex((r) => r.id === row.id)
      if (a >= 0 && b >= 0) selection.set(rows.slice(Math.min(a, b), Math.max(a, b) + 1).map((r) => r.id))
      return
    } else {
      selection.set([row.id])
    }
    setAnchor(row.id)
  }

  const over = (row: LayerRow, e: DragEvent<HTMLElement>) => {
    if (!dragging) return
    const rect = e.currentTarget.getBoundingClientRect()
    const position = dropPosition(e.clientY - rect.top, rect.height, CONTAINER_TYPES.has(row.type))
    const target = dropTarget(file, row, position)
    if (!target || !canDrop(file, dragging, target)) {
      setHint(null)
      return
    }
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    if (hint?.id !== row.id || hint.position !== position) setHint({ id: row.id, position })
  }

  const drop = (row: LayerRow, e: DragEvent<HTMLElement>) => {
    e.preventDefault()
    const target = hint && hint.id === row.id ? dropTarget(file, row, hint.position) : null
    if (target && dragging) actions.moveLayers(dragging, target)
    setHint(null)
    setDragging(null)
  }

  if (rows.length === 0) return <p className="px-3 pt-2 text-slate-400">No layers yet</p>

  return (
    <ul ref={list} role="tree" aria-label="Layer tree" aria-multiselectable className="min-h-0 flex-1 overflow-auto py-1" onDragLeave={(e) => {
      if (e.currentTarget === e.target) setHint(null)
    }}>
      {rows.map((row) => {
        const isSelected = selectedSet.has(row.id)
        const h = hint?.id === row.id ? hint.position : null
        return (
          <li
            key={row.id}
            role="treeitem"
            aria-selected={isSelected}
            aria-expanded={row.hasChildren ? row.expanded : undefined}
            aria-level={row.depth + 1}
            data-layer={row.id}
            draggable={renaming !== row.id}
            onDragStart={(e) => {
              const ids = isSelected ? [...selected] : [row.id]
              if (!isSelected) selection.set([row.id])
              setDragging(ids)
              e.dataTransfer.effectAllowed = 'move'
              e.dataTransfer.setData('text/plain', ids.join(','))
            }}
            onDragEnd={() => {
              setDragging(null)
              setHint(null)
            }}
            onDragOver={(e) => over(row, e)}
            onDrop={(e) => drop(row, e)}
            onClick={(e) => click(row, e)}
            className={`group relative flex h-7 cursor-default items-center gap-1 pr-1 text-xs ${
              isSelected ? 'bg-sky-100 text-slate-900' : 'text-slate-700 hover:bg-slate-50'
            } ${row.visible ? '' : 'text-slate-400'} ${h === 'inside' ? 'outline outline-2 -outline-offset-2 outline-sky-500' : ''}`}
            style={{ paddingLeft: 8 + row.depth * 14 }}
          >
            {h === 'before' && <span className="pointer-events-none absolute inset-x-0 top-0 h-0.5 bg-sky-500" />}
            {h === 'after' && <span className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 bg-sky-500" />}
            <button
              type="button"
              aria-label={row.expanded ? `Collapse ${layerLabel(row)}` : `Expand ${layerLabel(row)}`}
              className={`w-3 shrink-0 text-[10px] text-slate-400 ${row.hasChildren ? '' : 'invisible'}`}
              onClick={(e) => {
                e.stopPropagation()
                toggleOpen(row.id)
              }}
            >
              {row.expanded ? '▾' : '▸'}
            </button>
            <span aria-hidden className="w-4 shrink-0 text-center text-slate-400">
              {TYPE_ICONS[row.type] ?? '·'}
            </span>
            {renaming === row.id ? (
              <RenameInput
                initial={row.name}
                onDone={(name) => {
                  setRenaming(null)
                  if (name !== null && name.trim() !== '' && name !== row.name) file.update(row.id, { name: name.trim() })
                }}
              />
            ) : (
              <span
                className="min-w-0 flex-1 truncate"
                onDoubleClick={(e) => {
                  e.stopPropagation()
                  setRenaming(row.id)
                }}
              >
                {layerLabel(row)}
              </span>
            )}
            <button
              type="button"
              aria-label={row.locked ? `Unlock ${layerLabel(row)}` : `Lock ${layerLabel(row)}`}
              aria-pressed={row.locked}
              className={`shrink-0 rounded px-1 text-[11px] hover:bg-slate-200 ${row.locked ? '' : 'invisible group-hover:visible'}`}
              onClick={(e) => {
                e.stopPropagation()
                toggleFlag(file, [row.id], 'locked')
              }}
            >
              {row.locked ? '🔒' : '🔓'}
            </button>
            <button
              type="button"
              aria-label={row.visible ? `Hide ${layerLabel(row)}` : `Show ${layerLabel(row)}`}
              aria-pressed={!row.visible}
              className={`shrink-0 rounded px-1 text-[11px] hover:bg-slate-200 ${row.visible ? 'invisible group-hover:visible' : ''}`}
              onClick={(e) => {
                e.stopPropagation()
                toggleFlag(file, [row.id], 'visible')
              }}
            >
              {row.visible ? '👁' : '–'}
            </button>
          </li>
        )
      })}
    </ul>
  )
}

function RenameInput({ initial, onDone }: { initial: string; onDone: (name: string | null) => void }) {
  const [value, setValue] = useState(initial)
  const done = useRef(false)
  const finish = (name: string | null) => {
    if (done.current) return
    done.current = true
    onDone(name)
  }
  return (
    <input
      aria-label="Layer name"
      autoFocus
      className="min-w-0 flex-1 rounded border border-sky-500 px-1 text-xs focus:outline-none"
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onFocus={(e) => e.target.select()}
      onClick={(e) => e.stopPropagation()}
      onBlur={() => finish(value)}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Enter') finish(value)
        if (e.key === 'Escape') finish(null)
      }}
    />
  )
}
