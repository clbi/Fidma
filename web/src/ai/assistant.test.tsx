import { afterEach, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AssistantPanel } from './AssistantPanel.tsx'
import { parseEvents, type AssistantApi, type ChatMessage, type ChatRequest, type ChatHandlers } from './assistant.ts'

afterEach(() => {
  cleanup()
  sessionStorage.clear()
})

test('parseEvents splits server-sent events and keeps the rest', () => {
  const got: [string, string][] = []
  const rest = parseEvents('event: text\ndata: {"delta":"Hi"}\n\nevent: done\ndata: {}\n\nevent: te', (e, d) => got.push([e, d]))
  expect(got).toEqual([
    ['text', '{"delta":"Hi"}'],
    ['done', '{}'],
  ])
  expect(rest).toBe('event: te')
})

function fakeApi(turns: ((req: ChatRequest, h: ChatHandlers) => void)[]) {
  const requests: ChatRequest[] = []
  const api: AssistantApi = {
    info: async () => ({ enabled: true, mcp: { enabled: true, write: true, url: '/mcp' } }),
    send: vi.fn(async (_fileId: string, req: ChatRequest, h: ChatHandlers) => {
      requests.push(req)
      turns.shift()!(req, h)
    }),
  }
  return { api, requests }
}

test('chats, shows a proposal and sends the decision', async () => {
  const proposal = { toolUseId: 't1', name: 'change_nodes', title: 'Change nodes', input: { fileId: 'f' }, summary: 'Change nodes: create frame "Hero"' }
  const asked: ChatMessage[] = [
    { role: 'user', content: [{ text: 'Add a hero' }] },
    { role: 'assistant', content: [{ thinking: { provider: 'anthropic', signature: 's' } }, { text: 'I will add it.' }, { toolUse: { id: 't1', name: 'change_nodes', input: {} } }] },
  ]
  const { api, requests } = fakeApi([
    (_req, h) => {
      h.onText('I will add it.')
      h.onDone(asked, { results: [], proposals: [proposal] })
    },
    (req, h) => {
      h.onDone([...req.messages, { role: 'user', content: [{ toolResult: { toolUseId: 't1', content: '{}' } }] }, { role: 'assistant', content: [{ text: 'Done.' }] }], null)
    },
  ])
  render(<AssistantPanel fileId="f" selection={['n1']} pageId="p1" api={api} />)
  fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Add a hero' } })
  fireEvent.click(screen.getByText('Send'))

  await screen.findByText('Change nodes: create frame "Hero"')
  expect(requests[0]).toMatchObject({ selection: ['n1'], pageId: 'p1', messages: [{ role: 'user', content: [{ text: 'Add a hero' }] }] })
  expect(screen.getByText('I will add it.')).toBeInTheDocument()
  expect(screen.getByLabelText('Message')).toBeDisabled()
  expect(screen.getByText('Continue')).toBeDisabled()

  fireEvent.click(screen.getByText('Approve'))
  fireEvent.click(screen.getByText('Continue'))
  await screen.findByText('Done.')
  // The thinking block goes back unchanged with the pending turn.
  expect(requests[1]).toMatchObject({ messages: asked, pending: { proposals: [proposal] }, decisions: { t1: true } })
  expect(screen.queryByRole('group', { name: 'Proposed changes' })).toBeNull()
})

test('shows errors and keeps the conversation per file', async () => {
  const { api } = fakeApi([
    (req, h) => {
      h.onDone([...req.messages, { role: 'assistant', content: [{ text: 'Hello.' }] }], null)
    },
    (_req, h) => h.onError('The AI model call failed.'),
  ])
  const { unmount } = render(<AssistantPanel fileId="f2" selection={[]} api={api} />)
  fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Hi' } })
  fireEvent.click(screen.getByText('Send'))
  await screen.findByText('Hello.')
  unmount()

  render(<AssistantPanel fileId="f2" selection={[]} api={api} />)
  expect(screen.getByText('Hello.')).toBeInTheDocument()
  fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Again' } })
  fireEvent.click(screen.getByText('Send'))
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('The AI model call failed.'))
  fireEvent.click(screen.getByText('New chat'))
  expect(screen.queryByText('Hello.')).toBeNull()
})
