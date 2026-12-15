import { useEffect, useLayoutEffect, useRef } from 'react'

export interface CanvasSize {
  width: number
  height: number
}

export interface CanvasHostProps {
  /**
   * Called once with the host element; the renderer (C-01) attaches its
   * canvas here. Return a cleanup function to detach.
   */
  mount?: (element: HTMLDivElement) => (() => void) | void
  /** Called with the host's CSS pixel size whenever it changes. */
  onResize?: (size: CanvasSize) => void
}

/** The area between the panels where the canvas lives. */
export function CanvasHost({ mount, onResize }: CanvasHostProps) {
  const ref = useRef<HTMLDivElement>(null)
  const resize = useRef(onResize)
  useLayoutEffect(() => {
    resize.current = onResize
  })

  useEffect(() => {
    const element = ref.current
    if (!element || !mount) return
    return mount(element) ?? undefined
  }, [mount])

  useEffect(() => {
    const element = ref.current
    if (!element || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect
      resize.current?.({ width, height })
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  return (
    <div
      ref={ref}
      data-testid="canvas-host"
      className="relative min-w-0 flex-1 touch-none overflow-hidden bg-slate-100 [background-image:radial-gradient(#cbd5e1_1px,transparent_1px)] [background-size:16px_16px]"
    />
  )
}
