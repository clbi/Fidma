// Tools on the editor toolbar. Each tool's behaviour on the canvas lands in
// its own file under ./tools/ (E-03 to E-07); this list is what the shell
// shows and which key selects it.

export type ToolId =
  | 'move'
  | 'frame'
  | 'rectangle'
  | 'ellipse'
  | 'line'
  | 'arrow'
  | 'polygon'
  | 'star'
  | 'pen'
  | 'text'
  | 'hand'
  | 'comment'

export interface ToolInfo {
  id: ToolId
  label: string
  /** Shortcut that selects the tool; some tools have none. */
  keys?: string
}

export const tools: readonly ToolInfo[] = [
  { id: 'move', label: 'Move', keys: 'V' },
  { id: 'frame', label: 'Frame', keys: 'F' },
  { id: 'rectangle', label: 'Rectangle', keys: 'R' },
  { id: 'ellipse', label: 'Ellipse', keys: 'O' },
  { id: 'line', label: 'Line', keys: 'L' },
  { id: 'arrow', label: 'Arrow', keys: 'Shift+L' },
  { id: 'polygon', label: 'Polygon' },
  { id: 'star', label: 'Star' },
  { id: 'pen', label: 'Pen', keys: 'P' },
  { id: 'text', label: 'Text', keys: 'T' },
  { id: 'hand', label: 'Hand', keys: 'H' },
  { id: 'comment', label: 'Comment', keys: 'C' },
]
