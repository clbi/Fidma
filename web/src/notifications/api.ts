/** Notification calls (K-03); the store takes an implementation so tests can pass a fake. */
import { api as defaultApi, throwIfError, type Schemas } from '../api/client.ts'

export type Notification = Schemas['Notification']
export type NotificationList = Schemas['NotificationList']
export type NotificationSettings = Schemas['NotificationSettings']

export interface NotificationApi {
  list(): Promise<NotificationList>
  markRead(ids: string[] | 'all'): Promise<void>
  settings(): Promise<NotificationSettings>
  setEmail(email: boolean): Promise<NotificationSettings>
}

/** The calls over an API client (the app's, or a test's). */
export function notificationApi(api: typeof defaultApi = defaultApi): NotificationApi {
  return {
    async list() {
      return throwIfError(await api.GET('/notifications', { params: { query: { limit: 30 } } }))
    },
    async markRead(ids) {
      throwIfError(await api.POST('/notifications/read', { body: ids === 'all' ? { all: true } : { ids } }))
    },
    async settings() {
      return throwIfError(await api.GET('/notifications/settings'))
    },
    async setEmail(email) {
      return throwIfError(await api.PUT('/notifications/settings', { body: { email } }))
    },
  }
}

/** One line about a notification, for the list. */
export function describe(n: Notification): string {
  const who = n.actorName || 'Someone'
  switch (n.kind) {
    case 'mention':
      return `${who} mentioned you in ${n.resourceName}`
    case 'reply':
      return `${who} replied in ${n.resourceName}`
    default: {
      const what = n.resource === 'teams' ? 'the team' : n.resource === 'projects' ? 'the project' : 'the file'
      const role = n.role ?? 'a member'
      const article = /^[aeiou]/.test(role) ? 'an' : 'a'
      return `${who} made you ${n.role ? `${article} ${role}` : role} of ${what} ${n.resourceName}`
    }
  }
}
