import type { NodeId } from '../../doc/schema.ts'

/** The address that opens the prototype for whoever has a share link. */
export function presentShareUrl(linkUrl: string, nodeId: NodeId | null, origin = globalThis.location?.origin ?? 'http://localhost'): string {
  const url = new URL(linkUrl, origin)
  url.searchParams.set('present', '1')
  if (nodeId) url.searchParams.set('node', nodeId)
  return url.toString()
}
