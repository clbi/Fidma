import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  type RouterHistory,
} from '@tanstack/react-router'
import { EditorShell } from './editor/EditorShell.tsx'
import { FileBrowser } from './files/FileBrowser.tsx'

const rootRoute = createRootRoute({ component: Outlet })

const filesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  component: FileBrowser,
})

const editorRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/file/$fileId',
  component: function EditorPage() {
    const { fileId } = editorRoute.useParams()
    return <EditorShell key={fileId} fileId={fileId} />
  },
})

const routeTree = rootRoute.addChildren([filesRoute, editorRoute])

export function createAppRouter(history?: RouterHistory) {
  return createRouter({ routeTree, history })
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof createAppRouter>
  }
}
