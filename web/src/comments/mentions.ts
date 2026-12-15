/**
 * @mentions in comment text (K-02). The text stays plain: a mention is
 * written as "@Name", and the ids of the people mentioned travel next to it.
 */

export interface Mentionable {
  userId: string
  name: string
}

/** The word being typed after an "@" right before the caret, if any. */
export function mentionQuery(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret)
  const m = /(^|\s)@([^\s@]{0,40})$/u.exec(before)
  if (!m) return null
  return { start: caret - m[2].length - 1, query: m[2] }
}

/** People whose name or any word of it starts with `query`, best first. */
export function suggest(people: readonly Mentionable[], query: string, limit = 6): Mentionable[] {
  const q = query.toLocaleLowerCase()
  const scored: Array<[number, Mentionable]> = []
  for (const p of people) {
    const name = p.name.toLocaleLowerCase()
    if (name.startsWith(q)) scored.push([0, p])
    else if (name.split(/\s+/).some((w) => w.startsWith(q))) scored.push([1, p])
  }
  scored.sort((a, b) => a[0] - b[0] || a[1].name.localeCompare(b[1].name))
  return scored.slice(0, limit).map(([, p]) => p)
}

/** Replaces the "@query" at `start` with "@Name " and returns the new text and caret. */
export function insertMention(text: string, start: number, caret: number, person: Mentionable): { text: string; caret: number } {
  const inserted = `@${person.name} `
  return { text: text.slice(0, start) + inserted + text.slice(caret), caret: start + inserted.length }
}

/** The ids of the picked people whose "@Name" is still in the text. */
export function mentionedIn(text: string, picked: readonly Mentionable[]): string[] {
  const ids = new Set<string>()
  for (const p of picked) if (text.includes(`@${p.name}`)) ids.add(p.userId)
  return [...ids]
}

/** Splits text into plain parts and mentions of the given names, for display. */
export function splitMentions(text: string, names: readonly string[]): Array<{ text: string; mention: boolean }> {
  const sorted = [...new Set(names)].filter(Boolean).sort((a, b) => b.length - a.length)
  if (sorted.length === 0) return [{ text, mention: false }]
  const escaped = sorted.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  const re = new RegExp(`@(?:${escaped.join('|')})`, 'gu')
  const out: Array<{ text: string; mention: boolean }> = []
  let last = 0
  for (const m of text.matchAll(re)) {
    if (m.index > last) out.push({ text: text.slice(last, m.index), mention: false })
    out.push({ text: m[0], mention: true })
    last = m.index + m[0].length
  }
  if (last < text.length) out.push({ text: text.slice(last), mention: false })
  return out
}
