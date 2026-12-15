/**
 * Where things go in present mode (O-04): the device frame, the screen area
 * inside it, the scale of the prototype's frames, and overlay positions.
 * All in CSS pixels of the present view.
 */
import type { OverlayPosition, PrototypeDevice } from '../../doc/schema.ts'

export interface Box {
  x: number
  y: number
  w: number
  h: number
}

export interface DeviceSpec {
  /** Screen size of the device, in CSS pixels. */
  screen: { w: number; h: number }
  /** Bezel width around the screen. */
  bezel: number
  /** Extra space above the screen (a browser bar). */
  bar: number
  /** Corner radius of the device body. */
  radius: number
  /** Corner radius of the screen. */
  screenRadius: number
}

export const DEVICES: Record<Exclude<PrototypeDevice, 'none'>, DeviceSpec> = {
  phone: { screen: { w: 390, h: 844 }, bezel: 14, bar: 0, radius: 56, screenRadius: 44 },
  tablet: { screen: { w: 820, h: 1180 }, bezel: 22, bar: 0, radius: 40, screenRadius: 20 },
  desktop: { screen: { w: 1440, h: 900 }, bezel: 0, bar: 32, radius: 10, screenRadius: 0 },
}

/** Space kept free around the prototype. */
export const MARGIN = 32

export interface PresentLayout {
  /** The device body, or null without a device. */
  device: (Box & { spec: DeviceSpec; scale: number }) | null
  /** The area the screens are drawn in. */
  screen: Box
  /** Frame units to CSS pixels. */
  scale: number
}

/**
 * Lays out a frame of the given size. Without a device the frame is shown
 * whole, never enlarged. With a device the frame fills the device's width
 * and scrolls when it is taller than the screen.
 */
export function presentLayout(view: { w: number; h: number }, frame: { w: number; h: number }, device: PrototypeDevice): PresentLayout {
  const availW = Math.max(1, view.w - 2 * MARGIN)
  const availH = Math.max(1, view.h - 2 * MARGIN)
  const fw = Math.max(1, frame.w)
  const fh = Math.max(1, frame.h)
  if (device === 'none') {
    const scale = Math.min(1, availW / fw, availH / fh)
    const w = fw * scale
    const h = fh * scale
    return { device: null, screen: { x: (view.w - w) / 2, y: (view.h - h) / 2, w, h }, scale }
  }
  const spec = DEVICES[device]
  const bodyW = spec.screen.w + 2 * spec.bezel
  const bodyH = spec.screen.h + 2 * spec.bezel + spec.bar
  const k = Math.min(1, availW / bodyW, availH / bodyH)
  const body = { x: (view.w - bodyW * k) / 2, y: (view.h - bodyH * k) / 2, w: bodyW * k, h: bodyH * k }
  const screen = { x: body.x + spec.bezel * k, y: body.y + (spec.bezel + spec.bar) * k, w: spec.screen.w * k, h: spec.screen.h * k }
  return { device: { ...body, spec, scale: k }, screen, scale: screen.w / fw }
}

/** Where an overlay of the given frame size goes on the screen. */
export function overlayBox(screen: Box, scale: number, size: { w: number; h: number }, position: OverlayPosition): Box {
  const w = size.w * scale
  const h = size.h * scale
  const cx = screen.x + (screen.w - w) / 2
  const cy = screen.y + (screen.h - h) / 2
  switch (position) {
    case 'center':
      return { x: cx, y: cy, w, h }
    case 'top':
      return { x: cx, y: screen.y, w, h }
    case 'bottom':
      return { x: cx, y: screen.y + screen.h - h, w, h }
    case 'left':
      return { x: screen.x, y: cy, w, h }
    case 'right':
      return { x: screen.x + screen.w - w, y: cy, w, h }
  }
}

export function boxContains(b: Box, x: number, y: number): boolean {
  return x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h
}

/** Largest scroll offset for content of a height on a screen (0 when it fits). */
export function maxScroll(screen: Box, contentHeight: number): number {
  return Math.max(0, contentHeight - screen.h)
}
