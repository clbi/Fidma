/**
 * Runs an export from the editor: builds a scene from the file, loads the
 * images the nodes use, renders every export setting and hands the files to
 * the browser as a download (one file, or a ZIP for several).
 */
import { Scene } from '../../canvas/scene.ts'
import type { FileDoc } from '../../doc/file.ts'
import type { NodeId, SceneNode } from '../../doc/schema.ts'
import { browserExportEnv, exportNodes, imageHashes, loadImages, type ExportedFile } from './export.ts'
import { makeZip } from './zip.ts'

/** Where images are loaded from (the editor's AssetStore fits). */
export interface ImageUrls {
  url(hash: string): Promise<string | null>
}

export function sceneOf(file: FileDoc): Scene {
  return Scene.fromNodes(file.nodes(), file.pages().map((p) => p.id))
}

function subtreeNodes(scene: Scene, ids: readonly NodeId[]): SceneNode[] {
  const out: SceneNode[] = []
  const walk = (id: NodeId) => {
    const n = scene.get(id)
    if (n && n.type !== 'page') out.push(n)
    for (const c of scene.childrenOf(id)) walk(c)
  }
  for (const id of ids) walk(id)
  return out
}

/** Renders the exports of the nodes in the browser. */
export async function exportFromFile(file: FileDoc, ids: readonly NodeId[], images?: ImageUrls): Promise<ExportedFile[]> {
  const scene = sceneOf(file)
  const hashes = imageHashes(subtreeNodes(scene, ids))
  const source = images && hashes.length > 0 ? await loadImages(hashes, (h) => images.url(h)) : undefined
  return exportNodes(scene, ids, browserExportEnv(source))
}

/** Top-level frames (and components) of a page, the default when nothing is selected. */
export function topFrames(file: FileDoc, pageId: NodeId): NodeId[] {
  return file
    .children(pageId)
    .filter((n) => n.type === 'frame' || n.type === 'component' || n.type === 'component-set')
    .map((n) => n.id)
}

/** Saves the files: one directly, several as a ZIP. */
export async function download(files: readonly ExportedFile[], zipName = 'Export.zip'): Promise<void> {
  if (files.length === 0) return
  const { name, blob } = files.length === 1 ? files[0] : { name: zipName, blob: await makeZip(files) }
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.style.display = 'none'
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
