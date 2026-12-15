// Keyboard shortcut registry for the editor (E-01).
//
// A shortcut is a key combination such as "V", "Mod+Z" or "Mod+Shift+Z".
// "Mod" is Cmd on macOS and Ctrl elsewhere. Letters are case-insensitive;
// Shift has to be named in the combination to match.

export interface Shortcut {
  /** Stable id, such as "tool.rectangle" or "view.toggle-ui". */
  id: string
  /** Key combination, such as "R" or "Mod+Shift+Z". */
  keys: string
  /** Text shown in menus and tooltips. */
  description: string
  run: (event: KeyboardEvent) => void
  /** Return false to let the key fall through, for example while editing text. */
  when?: () => boolean
}

export interface KeyCombo {
  key: string
  mod: boolean
  shift: boolean
  alt: boolean
}

const modifierNames = new Set(['mod', 'shift', 'alt'])

/** Parses "Mod+Shift+Z" into a combo. Throws on an empty or unknown modifier. */
export function parseCombo(keys: string): KeyCombo {
  const parts = keys.split('+').map((p) => p.trim().toLowerCase())
  const key = parts.pop()
  if (!key) throw new Error(`empty shortcut: "${keys}"`)
  for (const part of parts) {
    if (!modifierNames.has(part)) throw new Error(`unknown modifier "${part}" in "${keys}"`)
  }
  return {
    key: key === 'space' ? ' ' : key,
    mod: parts.includes('mod'),
    shift: parts.includes('shift'),
    alt: parts.includes('alt'),
  }
}

export function comboId(combo: KeyCombo): string {
  return [combo.mod && 'mod', combo.shift && 'shift', combo.alt && 'alt', combo.key]
    .filter(Boolean)
    .join('+')
}

export function isMac(platform = globalThis.navigator?.platform ?? ''): boolean {
  return /mac|iphone|ipad/i.test(platform)
}

/** Returns the combo id of a keyboard event, or undefined for a bare modifier key. */
export function eventComboId(event: KeyboardEvent, mac: boolean): string | undefined {
  const key = event.key.toLowerCase()
  if (['meta', 'control', 'shift', 'alt'].includes(key)) return undefined
  const mod = mac ? event.metaKey : event.ctrlKey
  // Ctrl on macOS and Meta elsewhere are not part of any combo.
  if (mac ? event.ctrlKey : event.metaKey) return undefined
  return comboId({ key, mod, shift: event.shiftKey, alt: event.altKey })
}

/** Formats a combo for display, such as "⌘⇧Z" on macOS and "Ctrl+Shift+Z" elsewhere. */
export function formatCombo(keys: string, mac = isMac()): string {
  const combo = parseCombo(keys)
  const key = combo.key === ' ' ? 'Space' : combo.key.length === 1 ? combo.key.toUpperCase() : keys.split('+').pop()!
  if (mac) {
    return `${combo.mod ? '⌘' : ''}${combo.alt ? '⌥' : ''}${combo.shift ? '⇧' : ''}${key}`
  }
  return [combo.mod && 'Ctrl', combo.alt && 'Alt', combo.shift && 'Shift', key].filter(Boolean).join('+')
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof (target as HTMLElement).tagName !== 'string') return false
  const el = target as HTMLElement
  return el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName)
}

export class ShortcutRegistry {
  private readonly byCombo = new Map<string, Shortcut>()
  private readonly byId = new Map<string, Shortcut>()
  private readonly mac: boolean

  constructor(options: { mac?: boolean } = {}) {
    this.mac = options.mac ?? isMac()
  }

  /**
   * Adds a shortcut and returns a function that removes it. Registering a
   * second shortcut for the same keys or id throws, so conflicts show up in
   * development instead of one shortcut silently shadowing another.
   */
  register(shortcut: Shortcut): () => void {
    const id = comboId(parseCombo(shortcut.keys))
    const existing = this.byCombo.get(id)
    if (existing) {
      throw new Error(`shortcut ${shortcut.keys} for "${shortcut.id}" is already used by "${existing.id}"`)
    }
    if (this.byId.has(shortcut.id)) throw new Error(`shortcut id "${shortcut.id}" is already registered`)
    this.byCombo.set(id, shortcut)
    this.byId.set(shortcut.id, shortcut)
    return () => {
      if (this.byCombo.get(id) === shortcut) this.byCombo.delete(id)
      if (this.byId.get(shortcut.id) === shortcut) this.byId.delete(shortcut.id)
    }
  }

  get(id: string): Shortcut | undefined {
    return this.byId.get(id)
  }

  list(): Shortcut[] {
    return [...this.byId.values()]
  }

  /** Runs the matching shortcut. Returns true when one ran (and the event was prevented). */
  handle(event: KeyboardEvent): boolean {
    if (event.defaultPrevented || event.isComposing || isEditableTarget(event.target)) return false
    const id = eventComboId(event, this.mac)
    if (!id) return false
    const shortcut = this.byCombo.get(id)
    if (!shortcut || (shortcut.when && !shortcut.when())) return false
    event.preventDefault()
    shortcut.run(event)
    return true
  }
}
