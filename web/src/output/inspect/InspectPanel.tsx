// Inspect mode (O-05): read-only handoff details for the selection. Size and
// position, CSS to copy, the colours and text styles used, and the assets to
// export. Without a selection it lists what the page uses. Hovering a layer
// on the canvas while this tab is open shows its distance to the selection.
import { useState } from 'react'
import type { FileDoc } from '../../doc/file.ts'
import type { FidmaNode, NodeId } from '../../doc/schema.ts'
import { Section } from '../../editor/fields.tsx'
import { useFileChanges } from '../../editor/use-doc.ts'
import { download, exportFromFile, type ImageUrls } from '../export/run.ts'
import { lineHeightCSS, nodeCSS, textStyleCSS } from './css.ts'
import { collectAssets, collectColors, collectTextStyles, subtree } from './inspect.ts'

export type Copier = (text: string) => Promise<void>
export type AssetExporter = (file: FileDoc, node: FidmaNode, images?: ImageUrls) => Promise<void>

const copyText: Copier = (text) => navigator.clipboard.writeText(text)

const exportAsset: AssetExporter = async (file, node, images) => {
  await download(await exportFromFile(file, [node.id], images), `${node.name}.zip`)
}

const num = (n: number) => String(Math.round(n * 100) / 100)

const TYPE_LABEL: Partial<Record<FidmaNode['type'], string>> = { 'component-set': 'Component set' }

function typeLabel(t: FidmaNode['type']): string {
  return TYPE_LABEL[t] ?? t.charAt(0).toUpperCase() + t.slice(1)
}

export interface InspectPanelProps {
  file: FileDoc
  ids: readonly NodeId[]
  pageId?: NodeId
  images?: ImageUrls
  copy?: Copier
  exportNode?: AssetExporter
}

export function InspectPanel({ file, ids, pageId, images, copy = copyText, exportNode = exportAsset }: InspectPanelProps) {
  useFileChanges(file)
  const [copied, setCopied] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const nodes = ids.map((id) => file.node(id)).filter((n): n is FidmaNode => !!n && n.type !== 'page')
  const scope = nodes.length > 0 ? nodes.map((n) => n.id) : pageId ? file.children(pageId).map((n) => n.id) : []
  const all = subtree(file, scope)
  const colors = collectColors(file, all)
  const texts = collectTextStyles(file, all)
  const assets = collectAssets(all)
  const single = nodes.length === 1 ? nodes[0] : null
  const css = single ? nodeCSS(file, single).join('\n') : ''

  async function doCopy(key: string, text: string) {
    try {
      await copy(text)
      setCopied(key)
      setError(null)
    } catch {
      setError('Could not copy to the clipboard')
    }
  }

  async function doExport(node: FidmaNode) {
    try {
      await exportNode(file, node, images)
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Export failed')
    }
  }

  const copyButton = (key: string, text: string, label: string) => (
    <button type="button" aria-label={label} onClick={() => void doCopy(key, text)} className="rounded px-1.5 py-0.5 text-[11px] text-sky-700 hover:bg-sky-50">
      {copied === key ? 'Copied' : 'Copy'}
    </button>
  )

  return (
    <div className="text-xs text-slate-700">
      {single && single.type !== 'page' && (
        <Section title={single.name || typeLabel(single.type)}>
          <p className="text-slate-500">{typeLabel(single.type)}</p>
          <dl className="grid grid-cols-[auto_1fr_auto_1fr] gap-x-2 gap-y-1">
            <dt className="text-slate-500">X</dt>
            <dd>{num(single.x)}</dd>
            <dt className="text-slate-500">Y</dt>
            <dd>{num(single.y)}</dd>
            <dt className="text-slate-500">W</dt>
            <dd>{num(single.width)}</dd>
            <dt className="text-slate-500">H</dt>
            <dd>{num(single.height)}</dd>
            {single.rotation !== 0 && (
              <>
                <dt className="text-slate-500">Rotation</dt>
                <dd>{num(single.rotation)}°</dd>
              </>
            )}
            {single.opacity < 1 && (
              <>
                <dt className="text-slate-500">Opacity</dt>
                <dd>{num(single.opacity * 100)}%</dd>
              </>
            )}
          </dl>
        </Section>
      )}
      {nodes.length > 1 && (
        <Section title={`${nodes.length} layers`}>
          <p className="text-slate-500">Select one layer to see its CSS. Hover another layer on the canvas to measure.</p>
        </Section>
      )}
      {single && css && (
        <Section title="CSS" action={copyButton('css', css, 'Copy CSS')}>
          <pre aria-label="CSS code" className="overflow-x-auto whitespace-pre rounded bg-slate-50 p-2 font-mono text-[11px] leading-4 text-slate-800">
            {css}
          </pre>
        </Section>
      )}
      {single?.type === 'text' && (
        <Section title="Content" action={copyButton('text', single.characters, 'Copy text')}>
          <p className="whitespace-pre-wrap break-words">{single.characters}</p>
        </Section>
      )}
      {nodes.length === 0 && (
        <p className="border-b border-slate-200 p-3 text-slate-500">Select a layer to see its CSS. Below is what this page uses.</p>
      )}
      {colors.length > 0 && (
        <Section title="Colors">
          <ul className="flex flex-col gap-1">
            {colors.map((c) => (
              <li key={`${c.value}|${c.style ?? ''}`} className="flex items-center gap-2">
                <span aria-hidden className="h-4 w-4 shrink-0 rounded border border-slate-200" style={{ background: c.value }} />
                <span className="min-w-0 flex-1 truncate">
                  {c.style && <span className="mr-1 text-slate-900">{c.style}</span>}
                  <span className="font-mono text-slate-500">{c.value}</span>
                </span>
                {copyButton(`color:${c.value}|${c.style ?? ''}`, c.value, `Copy ${c.style ?? c.value}`)}
              </li>
            ))}
          </ul>
        </Section>
      )}
      {texts.length > 0 && (
        <Section title="Text styles">
          <ul className="flex flex-col gap-2">
            {texts.map((t, i) => {
              const label = t.name ?? `${t.style.fontFamily} ${t.style.fontWeight}`
              return (
                <li key={i} className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-slate-900">{label}</p>
                    <p className="truncate text-slate-500">
                      {num(t.style.fontSize)}px · {lineHeightCSS(t.style.lineHeight)} · {t.sample}
                    </p>
                  </div>
                  {copyButton(`text:${i}`, textStyleCSS(t.style).join('\n'), `Copy ${label} CSS`)}
                </li>
              )
            })}
          </ul>
        </Section>
      )}
      {assets.length > 0 && (
        <Section title="Assets">
          <ul className="flex flex-col gap-1">
            {assets.map((a) => (
              <li key={a.id} className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate">{a.name || typeLabel(a.type)}</span>
                <button
                  type="button"
                  aria-label={`Export ${a.name}`}
                  onClick={() => void doExport(a)}
                  className="rounded px-1.5 py-0.5 text-[11px] text-sky-700 hover:bg-sky-50"
                >
                  Export
                </button>
              </li>
            ))}
          </ul>
        </Section>
      )}
      {error && (
        <p role="alert" className="p-3 text-red-600">
          {error}
        </p>
      )}
    </div>
  )
}
