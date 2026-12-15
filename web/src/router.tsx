import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  type RouterHistory,
} from '@tanstack/react-router'
import { OAuthConsent } from './ai/OAuthConsent.tsx'
import { authorizeParams } from './ai/oauth.ts'
import { EditorShell } from './editor/EditorShell.tsx'
import { FileBrowser } from './files/FileBrowser.tsx'
import { SetPassword } from './files/SetPassword.tsx'
import { PresentView } from './output/present/PresentView.tsx'
import { ShareRedeem } from './output/present/ShareRedeem.tsx'

const rootRoute = createRootRoute({ component: Outlet })

const filesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  component: () => <FileBrowser view={{ kind: 'recent' }} />,
})

const projectRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/project/$projectId',
  component: function ProjectPage() {
    const { projectId } = projectRoute.useParams()
    return <FileBrowser view={{ kind: 'project', projectId }} />
  },
})

const setPasswordRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/set-password',
  component: SetPassword,
})

const trashRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/trash',
  component: () => <FileBrowser view={{ kind: 'trash' }} />,
})

const appsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/apps',
  component: () => <FileBrowser view={{ kind: 'apps' }} />,
})

const peopleRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/people',
  component: () => <FileBrowser view={{ kind: 'people' }} />,
})

const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings',
  component: () => <FileBrowser view={{ kind: 'settings' }} />,
})

// The consent page of the OAuth flow for MCP clients (O-06). The raw query
// string is read as is: TanStack's search parsing would reinterpret values.
const oauthRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/oauth/authorize',
  component: () => <OAuthConsent params={authorizeParams(window.location.search)} />,
})

const editorRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/file/$fileId',
  // ?comment=<thread id> opens a comment thread (links in notifications, K-03).
  validateSearch: (search: Record<string, unknown>): { comment?: string } =>
    typeof search.comment === 'string' ? { comment: search.comment } : {},
  component: function EditorPage() {
    const { fileId } = editorRoute.useParams()
    const { comment } = editorRoute.useSearch()
    return <EditorShell key={fileId} fileId={fileId} openComment={comment} />
  },
})

const presentRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/present/$fileId',
  validateSearch: (search: Record<string, unknown>): { node?: string } => (typeof search.node === 'string' ? { node: search.node } : {}),
  component: function PresentPage() {
    const { fileId } = presentRoute.useParams()
    const { node } = presentRoute.useSearch()
    return <PresentView key={fileId} fileId={fileId} startId={node} />
  },
})

const shareRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/share/$token',
  validateSearch: (search: Record<string, unknown>): { present?: boolean; node?: string } => ({
    ...(search.present === 1 || search.present === '1' || search.present === true ? { present: true } : {}),
    ...(typeof search.node === 'string' ? { node: search.node } : {}),
  }),
  component: function SharePage() {
    const { token } = shareRoute.useParams()
    const { present, node } = shareRoute.useSearch()
    return <ShareRedeem token={token} present={present ?? false} node={node} />
  },
})

const routeTree = rootRoute.addChildren([filesRoute, projectRoute, trashRoute, appsRoute, peopleRoute, settingsRoute, oauthRoute, setPasswordRoute, editorRoute, presentRoute, shareRoute])

export function createAppRouter(history?: RouterHistory) {
  return createRouter({ routeTree, history })
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof createAppRouter>
  }
}
