// Team library calls (S-06) behind an interface, so panels can be tested
// without a server.
import { api, throwIfError, type Schemas } from '../api/client.ts'
import type { LibraryContent, LibraryInfo } from '../doc/systems/libraries.ts'

export interface LibraryApi {
  /** Libraries the user can read. */
  list(): Promise<LibraryInfo[]>
  /** A library with its content. */
  get(fileId: string): Promise<{ info: LibraryInfo; content: LibraryContent }>
  /** The file's own publish, or null when it has none. */
  own(fileId: string): Promise<LibraryInfo | null>
  publish(fileId: string, description: string, content: LibraryContent): Promise<LibraryInfo>
  unpublish(fileId: string): Promise<void>
}

export const serverLibraries: LibraryApi = {
  async list() {
    return throwIfError(await api.GET('/libraries'))
  },
  async get(fileId) {
    const { content, ...info } = throwIfError(await api.GET('/libraries/{fileId}', { params: { path: { fileId } } }))
    return { info, content: content as unknown as LibraryContent }
  },
  async own(fileId) {
    const res = await api.GET('/files/{fileId}/library', { params: { path: { fileId } } })
    if (res.response.status === 404) return null
    return throwIfError(res)
  },
  async publish(fileId, description, content) {
    return throwIfError(
      await api.PUT('/files/{fileId}/library', {
        params: { path: { fileId } },
        body: { description, content: content as unknown as Schemas['LibraryContent'] },
      }),
    )
  },
  async unpublish(fileId) {
    throwIfError(await api.DELETE('/files/{fileId}/library', { params: { path: { fileId } } }))
  },
}
