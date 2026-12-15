/**
 * Data for the file browser (E-02): queries and mutations on the files API
 * (F-07) through TanStack Query. The API client comes from context so tests
 * can pass one with a fake fetch.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createContext, useContext } from 'react'
import { api as defaultApi, ApiError, throwIfError, type Schemas } from '../api/client.ts'

export type ApiClient = typeof defaultApi
export type Team = Schemas['Team']
export type Project = Schemas['Project']
export type FileInfo = Schemas['File']
export type Me = Schemas['Me']

export const ApiContext = createContext<ApiClient>(defaultApi)

export function useApi(): ApiClient {
  return useContext(ApiContext)
}

/** Query keys, so mutations know what to refresh. */
export const keys = {
  me: ['me'] as const,
  authConfig: ['auth-config'] as const,
  teams: ['teams'] as const,
  projects: (teamId: string) => ['teams', teamId, 'projects'] as const,
  project: (projectId: string) => ['projects', projectId] as const,
  projectFiles: (projectId: string) => ['projects', projectId, 'files'] as const,
  recent: ['files', 'recent'] as const,
  file: (fileId: string) => ['files', fileId] as const,
  trash: ['trash'] as const,
}

/** The signed-in person; null when nobody is signed in. */
export function useMe() {
  const client = useApi()
  return useQuery({
    queryKey: keys.me,
    queryFn: async (): Promise<Me | null> => {
      const res = await client.GET('/me')
      if (res.response.status === 401) return null
      return throwIfError(res)
    },
    retry: false,
  })
}

export function useAuthConfig() {
  const client = useApi()
  return useQuery({ queryKey: keys.authConfig, queryFn: async () => throwIfError(await client.GET('/auth/config')) })
}

export function useTeams() {
  const client = useApi()
  return useQuery({ queryKey: keys.teams, queryFn: async () => throwIfError(await client.GET('/teams')) })
}

export function useProjects(teamId: string) {
  const client = useApi()
  return useQuery({
    queryKey: keys.projects(teamId),
    queryFn: async () => throwIfError(await client.GET('/teams/{teamId}/projects', { params: { path: { teamId } } })),
  })
}

export function useProject(projectId: string) {
  const client = useApi()
  return useQuery({
    queryKey: keys.project(projectId),
    queryFn: async () => throwIfError(await client.GET('/projects/{projectId}', { params: { path: { projectId } } })),
  })
}

export function useProjectFiles(projectId: string) {
  const client = useApi()
  return useQuery({
    queryKey: keys.projectFiles(projectId),
    queryFn: async () => throwIfError(await client.GET('/projects/{projectId}/files', { params: { path: { projectId } } })),
  })
}

/** One file with the caller's role; only for files on the server. */
export function useFileInfo(fileId: string, enabled = true) {
  const client = useApi()
  return useQuery({
    queryKey: keys.file(fileId),
    enabled,
    queryFn: async () => throwIfError(await client.GET('/files/{fileId}', { params: { path: { fileId } } })),
  })
}

export function useRecentFiles() {
  const client = useApi()
  return useQuery({ queryKey: keys.recent, queryFn: async () => throwIfError(await client.GET('/files/recent')) })
}

export function useTrash() {
  const client = useApi()
  return useQuery({ queryKey: keys.trash, queryFn: async () => throwIfError(await client.GET('/trash')) })
}

/** Every change to files or projects refreshes the lists; they are small. */
function useInvalidate() {
  const qc = useQueryClient()
  return () => qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== keys.me[0] && q.queryKey[0] !== keys.authConfig[0] })
}

/** The browser's mutations, each refreshing the lists when done. */
export function useFileActions() {
  const client = useApi()
  const qc = useQueryClient()
  const m = useListMutation
  return {
    login: useMutation({
      mutationFn: async (body: { email: string; password: string }) => throwIfError(await client.POST('/auth/login', { body })),
      onSuccess: (me) => qc.setQueryData(keys.me, me),
    }),
    logout: useMutation({
      mutationFn: async () => {
        await client.POST('/auth/logout')
      },
      onSuccess: () => {
        qc.setQueryData(keys.me, null)
        qc.removeQueries({ predicate: (q) => q.queryKey[0] !== keys.me[0] })
      },
    }),
    createTeam: m(async (name: string) => throwIfError(await client.POST('/teams', { body: { name } }))),
    createProject: m(async ({ teamId, name }: { teamId: string; name: string }) =>
      throwIfError(await client.POST('/teams/{teamId}/projects', { params: { path: { teamId } }, body: { name } })),
    ),
    renameProject: m(async ({ projectId, name }: { projectId: string; name: string }) =>
      throwIfError(await client.PATCH('/projects/{projectId}', { params: { path: { projectId } }, body: { name } })),
    ),
    trashProject: m(async (projectId: string) =>
      throwIfError(await client.POST('/projects/{projectId}/trash', { params: { path: { projectId } } })),
    ),
    restoreProject: m(async (projectId: string) =>
      throwIfError(await client.POST('/projects/{projectId}/restore', { params: { path: { projectId } } })),
    ),
    deleteProject: m(async (projectId: string) => {
      const res = await client.DELETE('/projects/{projectId}', { params: { path: { projectId } } })
      if (!res.response.ok) throwIfError(res)
    }),
    createFile: m(async ({ projectId, name }: { projectId: string; name?: string }) =>
      throwIfError(await client.POST('/projects/{projectId}/files', { params: { path: { projectId } }, body: { name: name ?? 'Untitled' } })),
    ),
    updateFile: m(async ({ fileId, name, projectId }: { fileId: string; name?: string; projectId?: string }) =>
      throwIfError(await client.PATCH('/files/{fileId}', { params: { path: { fileId } }, body: { name, projectId } })),
    ),
    duplicateFile: m(async (fileId: string) =>
      throwIfError(await client.POST('/files/{fileId}/duplicate', { params: { path: { fileId } }, body: {} })),
    ),
    trashFile: m(async (fileId: string) => throwIfError(await client.POST('/files/{fileId}/trash', { params: { path: { fileId } } }))),
    restoreFile: m(async (fileId: string) =>
      throwIfError(await client.POST('/files/{fileId}/restore', { params: { path: { fileId } } })),
    ),
    deleteFile: m(async (fileId: string) => {
      const res = await client.DELETE('/files/{fileId}', { params: { path: { fileId } } })
      if (!res.response.ok) throwIfError(res)
    }),
  }
}

/** A mutation that refreshes the lists when it succeeds. */
function useListMutation<A, R>(fn: (a: A) => Promise<R>) {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: fn, onSuccess: () => invalidate() })
}

/** A message for an error from the API. */
export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message
  return err instanceof Error ? err.message : String(err)
}

/** URL of a file's thumbnail image. */
export function thumbnailUrl(file: Pick<FileInfo, 'id' | 'updatedAt'>): string {
  return `/api/v1/files/${encodeURIComponent(file.id)}/thumbnail?v=${encodeURIComponent(file.updatedAt)}`
}
