// Tools on the editor toolbar. Each tool's behaviour on the canvas lands in
// its own file under ./tools/ (E-03 to E-07); this list is what the shell
// shows and which key selects it.

export type ToolId =
  | 'move'
  | 'frame'
  | 'rectangle'
  | 'ellipse'
  | 'line'
  | 'pen'
  | 'text'
  | 'hand'
  | 'comment'

export interface ToolInfo {
  id: ToolId
  label: string
  keys: string
}

export const tools: readonly ToolInfo[] = [
  { id: 'move', label: 'Move', keys: 'V' },
  { id: 'frame', label: 'Frame', keys: 'F' },
  { id: 'rectangle', label: 'Rectangle', keys: 'R' },
  { id: 'ellipse', label: 'Ellipse', keys: 'O' },
  { id: 'line', label: 'Line', keys: 'L' },
  { id: 'pen', label: 'Pen', keys: 'P' },
  { id: 'text', label: 'Text', keys: 'T' },
  { id: 'hand', label: 'Hand', keys: 'H' },
  { id: 'comment', label: 'Comment', keys: 'C' },
]
