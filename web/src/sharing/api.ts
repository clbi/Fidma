/**
 * Data for the share dialog: members of a team, project or file, people to
 * add, and a file's share links (F-08, docs/permissions.md).
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { throwIfError, type Schemas } from '../api/client.ts'
import { useApi } from '../files/api.ts'

export type Role = Schemas['Role']
export type Member = Schemas['Member']
export type User = Schemas['User']
export type ShareLink = Schemas['ShareLink']
export type Resource = 'teams' | 'projects' | 'files'

/** What is being shared, with the caller's role on it. */
export interface ShareTarget {
  kind: Resource
  id: string
  name: string
  role: Role
}

export const roles: Role[] = ['viewer', 'commenter', 'editor', 'owner']

export const roleLabel: Record<Role, string> = {
  viewer: 'Can view',
  commenter: 'Can comment',
  editor: 'Can edit',
  owner: 'Owner',
}

/** How long a new share link works; 0 is never. */
export const linkDurations: Array<{ hours: number; label: string }> = [
  { hours: 1, label: '1 hour' },
  { hours: 24, label: '24 hours' },
  { hours: 24 * 7, label: '7 days' },
  { hours: 24 * 30, label: '30 days' },
  { hours: 0, label: 'Never expires' },
]

const rank = (r: Role) => roles.indexOf(r)

/** Whether someone with `role` may give or take away `other` (as the server decides). */
export function mayManage(role: Role, other: Role): boolean {
  return role === 'owner' || (role === 'editor' && rank(other) <= rank('commenter'))
}

/** The roles someone with `role` may give. */
export function givableRoles(role: Role): Role[] {
  return roles.filter((r) => mayManage(role, r))
}

export const shareKeys = {
  members: (kind: Resource, id: string) => ['members', kind, id] as const,
  users: (q: string) => ['users', 'search', q] as const,
  links: (fileId: string) => ['share-links', fileId] as const,
}

export function useMembers(target: Pick<ShareTarget, 'kind' | 'id'>) {
  const client = useApi()
  return useQuery({
    queryKey: shareKeys.members(target.kind, target.id),
    queryFn: async () =>
      throwIfError(await client.GET('/{resource}/{resourceId}/members', { params: { path: { resource: target.kind, resourceId: target.id } } })),
  })
}

/** People in the installation matching q; nothing for an empty q. */
export function useUserSearch(q: string) {
  const client = useApi()
  return useQuery({
    queryKey: shareKeys.users(q),
    enabled: q.trim() !== '',
    queryFn: async () => throwIfError(await client.GET('/users', { params: { query: { q: q.trim() } } })),
  })
}

export function useShareLinks(fileId: string, enabled: boolean) {
  const client = useApi()
  return useQuery({
    queryKey: shareKeys.links(fileId),
    enabled,
    queryFn: async () => throwIfError(await client.GET('/files/{fileId}/share-links', { params: { path: { fileId } } })),
  })
}

/** Changes to members and links; each refreshes what it changed. */
export function useShareActions(target: Pick<ShareTarget, 'kind' | 'id'>) {
  const client = useApi()
  const qc = useQueryClient()
  const path = { resource: target.kind, resourceId: target.id }
  const refreshMembers = () => qc.invalidateQueries({ queryKey: shareKeys.members(target.kind, target.id) })
  return {
    setMember: useMutation({
      mutationFn: async ({ userId, role }: { userId: string; role: Role }) =>
        throwIfError(await client.PUT('/{resource}/{resourceId}/members/{userId}', { params: { path: { ...path, userId } }, body: { role } })),
      onSuccess: refreshMembers,
    }),
    removeMember: useMutation({
      mutationFn: async (userId: string) => {
        const res = await client.DELETE('/{resource}/{resourceId}/members/{userId}', { params: { path: { ...path, userId } } })
        if (!res.response.ok) throwIfError(res)
      },
      onSuccess: refreshMembers,
    }),
    /** Creates an account (admins) and gives it a role here. */
    invite: useMutation({
      mutationFn: async ({ email, role }: { email: string; role: Role }) => {
        const invitation = throwIfError(await client.POST('/users', { body: { email, admin: false } }))
        throwIfError(
          await client.PUT('/{resource}/{resourceId}/members/{userId}', { params: { path: { ...path, userId: invitation.user.id } }, body: { role } }),
        )
        return invitation
      },
      onSuccess: () => {
        void qc.invalidateQueries({ queryKey: ['users'] })
        return refreshMembers()
      },
    }),
    createLink: useMutation({
      mutationFn: async ({ role, expiresInHours }: { role: 'viewer' | 'commenter'; expiresInHours: number }) =>
        throwIfError(
          await client.POST('/files/{fileId}/share-links', { params: { path: { fileId: target.id } }, body: { role, expiresInHours } }),
        ),
      onSuccess: () => qc.invalidateQueries({ queryKey: shareKeys.links(target.id) }),
    }),
    revokeLink: useMutation({
      mutationFn: async (shareLinkId: string) => {
        const res = await client.DELETE('/share-links/{shareLinkId}', { params: { path: { shareLinkId } } })
        if (!res.response.ok) throwIfError(res)
      },
      onSuccess: () => qc.invalidateQueries({ queryKey: shareKeys.links(target.id) }),
    }),
  }
}
