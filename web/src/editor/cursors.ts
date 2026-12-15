import type { Scene } from '../canvas'
import type { NodeId } from '../doc/schema.ts'
import { selectionFrame, type FrameHit, type HandleKind } from './transform.ts'

const RESIZE_CURSORS = ['ns-resize', 'nesw-resize', 'ew-resize', 'nwse-resize'] as const
const HANDLE_ANGLE: Record<HandleKind, number> = { n: 0, ne: 45, e: 90, se: 135, s: 180, sw: 225, w: 270, nw: 315 }

/** CSS cursor for a frame handle, turned with the selection's rotation. */
export function cursorFor(hit: FrameHit | null, scene: Scene, selection: readonly NodeId[]): string {
  if (!hit || hit.type === 'inside') return 'default'
  if (hit.type === 'rotate') return 'alias'
  const frame = selectionFrame(scene, selection)
  const rotation = frame ? (Math.atan2(frame.matrix[1], frame.matrix[0]) * 180) / Math.PI : 0
  const angle = (((HANDLE_ANGLE[hit.handle] + rotation) % 180) + 180) % 180
  return RESIZE_CURSORS[Math.round(angle / 45) % 4]
}
