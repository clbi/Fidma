import { useState } from 'react'
import type { FileDoc, NodePatch } from '../doc/file.ts'
import type { ExportFormat, ExportSetting, NodeId, SceneNode } from '../doc/schema.ts'
import { field, iconButton, Section, TextField } from '../editor/fields.tsx'
import { useFileChanges } from '../editor/use-doc.ts'
import { EXPORT_FORMATS, EXPORT_SCALES, nextSetting } from './export/export.ts'
import { download, exportFromFile, topFrames, type ImageUrls } from './export/run.ts'

const FORMAT_LABEL: Record<ExportFormat, string> = { png: 'PNG', jpg: 'JPG', svg: 'SVG', pdf: 'PDF' }

export type ExportRunner = (file: FileDoc, ids: readonly NodeId[], images?: ImageUrls) => Promise<void>

const runExport: ExportRunner = async (file, ids, images) => {
  const files = await exportFromFile(file, ids, images)
  const name = ids.length === 1 ? (file.node(ids[0])?.name ?? 'Export') : 'Export'
  await download(files, `${name}.zip`)
}

function SettingRow({ setting, index, onChange, onRemove }: { setting: ExportSetting; index: number; onChange: (s: ExportSetting) => void; onRemove: () => void }) {
  const raster = setting.format === 'png' || setting.format === 'jpg'
  return (
    <div role="group" aria-label={`Export ${index + 1}`} className="flex items-center gap-1">
      <select
        aria-label={`Export ${index + 1} scale`}
        className={`${field} w-16`}
        value={setting.scale}
        disabled={!raster}
        onChange={(e) => onChange({ ...setting, scale: Number(e.target.value) })}
      >
        {EXPORT_SCALES.map((s) => (
          <option key={s} value={s}>
            {s}x
          </option>
        ))}
      </select>
      <TextField label={`Export ${index + 1} suffix`} value={setting.suffix} placeholder="Suffix" onCommit={(v) => onChange({ ...setting, suffix: v.trim() })} />
      <select
        aria-label={`Export ${index + 1} format`}
        className={`${field} w-16`}
        value={setting.format}
        onChange={(e) => onChange({ ...setting, format: e.target.value as ExportFormat })}
      >
        {EXPORT_FORMATS.map((f) => (
          <option key={f} value={f}>
            {FORMAT_LABEL[f]}
          </option>
        ))}
      </select>
      <button type="button" aria-label={`Remove export ${index + 1}`} className={iconButton} onClick={onRemove}>
        −
      </button>
    </div>
  )
}

/**
 * The export section of the design panel (O-01): the selected layer's export
 * settings and a button that exports the selection. With nothing selected it
 * exports the page's top-level frames.
 */
export function ExportSection({
  file,
  ids,
  pageId,
  images,
  readOnly = false,
  run = runExport,
}: {
  file: FileDoc
  ids: readonly NodeId[]
  pageId?: NodeId
  images?: ImageUrls
  /** Viewers can export but not change the settings. */
  readOnly?: boolean
  run?: ExportRunner
}) {
  useFileChanges(file)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const nodes = ids.map((id) => file.node(id)).filter((n): n is SceneNode => !!n && n.type !== 'page')
  const single = nodes.length === 1 ? nodes[0] : null
  const list = single ? single.exportSettings : []
  const frames = nodes.length === 0 && pageId ? topFrames(file, pageId) : []
  const targets = nodes.length > 0 ? nodes.map((n) => n.id) : frames

  const set = (next: ExportSetting[]) => {
    if (single && !readOnly) file.update(single.id, { exportSettings: next } as NodePatch<'rectangle'>)
  }
  const label =
    nodes.length === 1 ? `Export ${single?.name || 'layer'}` : nodes.length > 1 ? `Export ${nodes.length} layers` : `Export ${frames.length} frame${frames.length === 1 ? '' : 's'}`

  const start = async () => {
    setBusy(true)
    setError(null)
    try {
      await run(file, targets, images)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Section
      title="Export"
      action={
        single && !readOnly ? (
          <button type="button" aria-label="Add export setting" title="Add export setting" className={iconButton} onClick={() => set([...list, nextSetting(list)])}>
            +
          </button>
        ) : undefined
      }
    >
      {!readOnly && list.map((s, i) => (
        <SettingRow
          key={i}
          setting={s}
          index={i}
          onChange={(next) => set(list.map((old, j) => (j === i ? next : old)))}
          onRemove={() => set(list.filter((_, j) => j !== i))}
        />
      ))}
      {single && !readOnly && list.length === 0 && <p className="text-[11px] text-slate-400">Exports as PNG at 1x; click + to choose.</p>}
      {nodes.length > 1 && <p className="text-[11px] text-slate-400">Each layer uses its own export settings.</p>}
      <button
        type="button"
        className="rounded border border-slate-300 px-2 py-1 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-40"
        disabled={busy || targets.length === 0}
        onClick={() => void start()}
      >
        {busy ? 'Exporting…' : label}
      </button>
      {error && (
        <p role="alert" className="text-[11px] text-red-600">
          {error}
        </p>
      )}
    </Section>
  )
}
