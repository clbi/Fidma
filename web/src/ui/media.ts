// Media queries for the layouts on phones and other small screens.
import { useSyncExternalStore } from 'react'

/** Screens narrower than Tailwind's md breakpoint get the phone layout. */
export const NARROW_QUERY = '(max-width: 767px)'
/** A finger rather than a mouse is the main pointer. */
export const COARSE_QUERY = '(pointer: coarse)'

function mediaList(query: string): MediaQueryList | null {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(query) : null
}

/** Whether the query matches now; false where media queries are not available (tests). */
export function matchesMedia(query: string): boolean {
  return mediaList(query)?.matches ?? false
}

/** Whether a media query matches, kept up to date as the window changes. */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (listener) => {
      const list = mediaList(query)
      list?.addEventListener('change', listener)
      return () => list?.removeEventListener('change', listener)
    },
    () => matchesMedia(query),
    () => false,
  )
}

/** True on phone-sized screens. */
export const useNarrow = () => useMediaQuery(NARROW_QUERY)
