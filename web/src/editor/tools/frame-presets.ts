/** Frame sizes offered while the frame tool is active (E-04). */
export interface FramePreset {
  group: string
  name: string
  width: number
  height: number
}

export const FRAME_PRESETS: readonly FramePreset[] = [
  { group: 'Phone', name: 'iPhone 16', width: 393, height: 852 },
  { group: 'Phone', name: 'iPhone 16 Pro Max', width: 440, height: 956 },
  { group: 'Phone', name: 'Android compact', width: 412, height: 917 },
  { group: 'Tablet', name: 'iPad mini', width: 744, height: 1133 },
  { group: 'Tablet', name: 'iPad Pro 11"', width: 834, height: 1210 },
  { group: 'Desktop', name: 'Desktop', width: 1440, height: 1024 },
  { group: 'Desktop', name: 'MacBook Air', width: 1280, height: 832 },
  { group: 'Desktop', name: 'Full HD', width: 1920, height: 1080 },
  { group: 'Presentation', name: 'Slide 16:9', width: 1920, height: 1080 },
  { group: 'Social', name: 'Instagram post', width: 1080, height: 1080 },
]

/** Gap between a new preset frame and what is already on the page. */
export const PRESET_GAP = 100
