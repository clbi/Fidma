import { describe, expect, test, vi } from 'vitest'
import { formatCombo, parseCombo, ShortcutRegistry } from './shortcuts.ts'

function key(key: string, init: KeyboardEventInit = {}, target?: EventTarget) {
  const event = new KeyboardEvent('keydown', { key, cancelable: true, ...init })
  if (target) Object.defineProperty(event, 'target', { value: target })
  return event
}

describe('parseCombo', () => {
  test('reads modifiers and key', () => {
    expect(parseCombo('Mod+Shift+Z')).toEqual({ key: 'z', mod: true, shift: true, alt: false })
    expect(parseCombo('Space')).toEqual({ key: ' ', mod: false, shift: false, alt: false })
  })
  test('rejects unknown modifiers', () => {
    expect(() => parseCombo('Hyper+Z')).toThrow(/unknown modifier/)
  })
})

describe('formatCombo', () => {
  test('uses symbols on macOS and names elsewhere', () => {
    expect(formatCombo('Mod+Shift+Z', true)).toBe('⌘⇧Z')
    expect(formatCombo('Mod+Shift+Z', false)).toBe('Ctrl+Shift+Z')
    expect(formatCombo('V', false)).toBe('V')
  })
})

describe('ShortcutRegistry', () => {
  test('runs the matching shortcut and prevents default', () => {
    const registry = new ShortcutRegistry({ mac: false })
    const run = vi.fn()
    registry.register({ id: 'undo', keys: 'Mod+Z', description: 'Undo', run })
    const event = key('z', { ctrlKey: true })
    expect(registry.handle(event)).toBe(true)
    expect(run).toHaveBeenCalledOnce()
    expect(event.defaultPrevented).toBe(true)
  })

  test('Mod is Cmd on macOS', () => {
    const registry = new ShortcutRegistry({ mac: true })
    const run = vi.fn()
    registry.register({ id: 'undo', keys: 'Mod+Z', description: 'Undo', run })
    expect(registry.handle(key('z', { ctrlKey: true }))).toBe(false)
    expect(registry.handle(key('z', { metaKey: true }))).toBe(true)
  })

  test('modifiers must match exactly', () => {
    const registry = new ShortcutRegistry({ mac: false })
    const undo = vi.fn()
    const redo = vi.fn()
    registry.register({ id: 'undo', keys: 'Mod+Z', description: 'Undo', run: undo })
    registry.register({ id: 'redo', keys: 'Mod+Shift+Z', description: 'Redo', run: redo })
    registry.handle(key('Z', { ctrlKey: true, shiftKey: true }))
    expect(redo).toHaveBeenCalledOnce()
    expect(undo).not.toHaveBeenCalled()
    expect(registry.handle(key('z'))).toBe(false)
  })

  test('ignores keys typed into inputs', () => {
    const registry = new ShortcutRegistry({ mac: false })
    const run = vi.fn()
    registry.register({ id: 'tool.rectangle', keys: 'R', description: 'Rectangle', run })
    expect(registry.handle(key('r', {}, document.createElement('input')))).toBe(false)
    expect(run).not.toHaveBeenCalled()
  })

  test('when() can turn a shortcut off', () => {
    const registry = new ShortcutRegistry({ mac: false })
    registry.register({ id: 'x', keys: 'X', description: 'X', run: vi.fn(), when: () => false })
    expect(registry.handle(key('x'))).toBe(false)
  })

  test('rejects conflicting keys and ids, and unregisters', () => {
    const registry = new ShortcutRegistry({ mac: false })
    const remove = registry.register({ id: 'a', keys: 'Mod+K', description: 'A', run: vi.fn() })
    expect(() => registry.register({ id: 'b', keys: 'mod+k', description: 'B', run: vi.fn() })).toThrow(/already used by "a"/)
    expect(() => registry.register({ id: 'a', keys: 'J', description: 'A', run: vi.fn() })).toThrow(/already registered/)
    remove()
    expect(registry.list()).toEqual([])
    registry.register({ id: 'b', keys: 'Mod+K', description: 'B', run: vi.fn() })
    expect(registry.get('b')?.keys).toBe('Mod+K')
  })
})
