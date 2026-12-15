import { RouterProvider, type RouterHistory } from '@tanstack/react-router'
import { useState } from 'react'
import { createAppRouter } from './router.tsx'

export function App({ history }: { history?: RouterHistory }) {
  const [router] = useState(() => createAppRouter(history))
  return <RouterProvider router={router} />
}
