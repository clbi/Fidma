/** Comment calls (K-02); the store takes an implementation so tests can pass a fake. */
import { api, throwIfError, type Schemas } from '../api/client.ts'
import type { CommentAnchor } from './anchor.ts'
import type { Mentionable } from './mentions.ts'

export type CommentThread = Schemas['CommentThread']
export type Comment = Schemas['Comment']
export type FileRole = Schemas['Role']

export interface CommentApi {
  /** The caller's role on the file. */
  role(fileId: string): Promise<FileRole>
  /** People who may see the file, for @mentions. */
  people(fileId: string): Promise<Mentionable[]>
  list(fileId: string): Promise<CommentThread[]>
  create(fileId: string, anchor: CommentAnchor, body: string, mentions: string[]): Promise<CommentThread>
  reply(fileId: string, threadId: string, body: string, mentions: string[]): Promise<CommentThread>
  resolve(fileId: string, threadId: string, resolved: boolean): Promise<CommentThread>
  move(fileId: string, threadId: string, anchor: CommentAnchor): Promise<CommentThread>
  edit(fileId: string, threadId: string, commentId: string, body: string, mentions: string[]): Promise<CommentThread>
  deleteThread(fileId: string, threadId: string): Promise<void>
  deleteComment(fileId: string, threadId: string, commentId: string): Promise<void>
}

const file = (fileId: string) => ({ path: { fileId } })
const thread = (fileId: string, threadId: string) => ({ path: { fileId, threadId } })

export const serverComments: CommentApi = {
  async role(fileId) {
    const f = throwIfError(await api.GET('/files/{fileId}', { params: file(fileId) }))
    return f.role
  },
  async people(fileId) {
    const members = throwIfError(
      await api.GET('/{resource}/{resourceId}/members', { params: { path: { resource: 'files', resourceId: fileId } } }),
    )
    return members.map((m) => ({ userId: m.user.id, name: m.user.name || m.user.email }))
  },
  async list(fileId) {
    return throwIfError(await api.GET('/files/{fileId}/comments', { params: { ...file(fileId), query: { resolved: 'all' } } }))
  },
  async create(fileId, anchor, body, mentions) {
    return throwIfError(await api.POST('/files/{fileId}/comments', { params: file(fileId), body: { anchor, body, mentions } }))
  },
  async reply(fileId, threadId, body, mentions) {
    return throwIfError(
      await api.POST('/files/{fileId}/comments/{threadId}/replies', { params: thread(fileId, threadId), body: { body, mentions } }),
    )
  },
  async resolve(fileId, threadId, resolved) {
    return throwIfError(await api.PATCH('/files/{fileId}/comments/{threadId}', { params: thread(fileId, threadId), body: { resolved } }))
  },
  async move(fileId, threadId, anchor) {
    return throwIfError(await api.PATCH('/files/{fileId}/comments/{threadId}', { params: thread(fileId, threadId), body: { anchor } }))
  },
  async edit(fileId, threadId, commentId, body, mentions) {
    return throwIfError(
      await api.PATCH('/files/{fileId}/comments/{threadId}/replies/{commentId}', {
        params: { path: { fileId, threadId, commentId } },
        body: { body, mentions },
      }),
    )
  },
  async deleteThread(fileId, threadId) {
    throwIfError(await api.DELETE('/files/{fileId}/comments/{threadId}', { params: thread(fileId, threadId) }))
  },
  async deleteComment(fileId, threadId, commentId) {
    throwIfError(
      await api.DELETE('/files/{fileId}/comments/{threadId}/replies/{commentId}', { params: { path: { fileId, threadId, commentId } } }),
    )
  },
}
