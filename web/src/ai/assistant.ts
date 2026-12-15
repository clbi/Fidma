// Client for the in-app assistant (O-06): POST /files/{fileId}/assistant
// streams server-sent events. The conversation lives in the browser and is
// sent with every turn; the server is stateless.
import { api, CSRF_HEADER, type Schemas } from '../api/client.ts'

export type ToolUse = { id: string; name: string; input: unknown }
export type ToolResult = { toolUseId: string; content: string; isError?: boolean }
/** thinking is the model's reasoning; it is kept and sent back unchanged, never shown. */
export type Block = { text?: string; toolUse?: ToolUse; toolResult?: ToolResult; thinking?: unknown }
export type ChatMessage = { role: 'user' | 'assistant'; content: Block[] }
export type Proposal = { toolUseId: string; name: string; title: string; input: Record<string, unknown>; summary: string }
export type Pending = { results: ToolResult[]; proposals: Proposal[] }
export type ToolEvent = { id: string; name: string; title: string; status: 'running' | 'done' | 'error' | 'proposed' }

export type ChatRequest = {
  messages: ChatMessage[]
  selection?: string[]
  pageId?: string
  pending?: Pending
  decisions?: Record<string, boolean>
}

export type ChatHandlers = {
  onText: (delta: string) => void
  onTool: (e: ToolEvent) => void
  onDone: (messages: ChatMessage[], pending: Pending | null) => void
  onError: (message: string) => void
}

export type AssistantInfo = Schemas['AssistantInfo']

/** The calls the assistant panel makes; tests pass fakes. */
export interface AssistantApi {
  info(): Promise<AssistantInfo>
  send(fileId: string, req: ChatRequest, h: ChatHandlers, signal?: AbortSignal): Promise<void>
}

/** Parses server-sent events from a text buffer and returns what is left over. */
export function parseEvents(buffer: string, emit: (event: string, data: string) => void): string {
  const parts = buffer.split('\n\n')
  const rest = parts.pop() ?? ''
  for (const part of parts) {
    let event = 'message'
    const data: string[] = []
    for (const line of part.split('\n')) {
      if (line.startsWith('event: ')) event = line.slice(7)
      else if (line.startsWith('data: ')) data.push(line.slice(6))
    }
    if (data.length) emit(event, data.join('\n'))
  }
  return rest
}

/** Sends a chat turn and streams the answer to the handlers. */
export async function sendChat(fileId: string, req: ChatRequest, h: ChatHandlers, signal?: AbortSignal) {
  const res = await fetch(`/api/v1/files/${encodeURIComponent(fileId)}/assistant`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', [CSRF_HEADER]: '1' },
    credentials: 'same-origin',
    body: JSON.stringify(req),
    signal,
  })
  if (!res.ok || !res.body) {
    const body = await res.json().catch(() => null)
    throw new Error(body?.error?.message ?? `The assistant answered with status ${res.status}`)
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  let finished = false
  const emit = (event: string, data: string) => {
    const d = JSON.parse(data)
    if (event === 'done' || event === 'error') finished = true
    if (event === 'text') h.onText(d.delta)
    else if (event === 'tool') h.onTool(d)
    else if (event === 'done') h.onDone(d.messages, d.pending ?? null)
    else if (event === 'error') h.onError(d.message)
  }
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buffer = parseEvents(buffer + value, emit)
  }
  if (!finished) h.onError('The connection was lost before the answer arrived. Send your question again.')
}

export const assistantApi: AssistantApi = {
  async info() {
    const { data, error } = await api.GET('/assistant')
    if (error || !data) throw new Error('assistant info unavailable')
    return data
  },
  send: sendChat,
}

/** The text of a message, without tool calls, results and reasoning. */
export function messageText(m: ChatMessage): string {
  return m.content
    .map((b) => b.text ?? '')
    .filter(Boolean)
    .join('\n\n')
}
