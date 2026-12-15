import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  type RouterHistory,
} from '@tanstack/react-router'
import { EditorShell } from './editor/EditorShell.tsx'
import { FileBrowser } from './files/FileBrowser.tsx'
import { SetPassword } from './files/SetPassword.tsx'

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

const editorRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/file/$fileId',
  component: function EditorPage() {
    const { fileId } = editorRoute.useParams()
    return <EditorShell key={fileId} fileId={fileId} />
  },
})

const routeTree = rootRoute.addChildren([filesRoute, projectRoute, trashRoute, setPasswordRoute, editorRoute])

export function createAppRouter(history?: RouterHistory) {
  return createRouter({ routeTree, history })
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof createAppRouter>
  }
}
