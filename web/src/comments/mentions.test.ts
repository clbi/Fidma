import { describe, expect, test } from 'vitest'
import { insertMention, mentionedIn, mentionQuery, splitMentions, suggest } from './mentions.ts'

const people = [
  { userId: '1', name: 'Ada Lovelace' },
  { userId: '2', name: 'Bo Svensson' },
  { userId: '3', name: 'Lars Ada' },
]

describe('mentions', () => {
  test('finds the word after @ at the caret', () => {
    expect(mentionQuery('hi @Ad', 6)).toEqual({ start: 3, query: 'Ad' })
    expect(mentionQuery('@', 1)).toEqual({ start: 0, query: '' })
    expect(mentionQuery('mail a@b', 8)).toBeNull()
    expect(mentionQuery('hi @Ada there', 13)).toBeNull()
  })

  test('suggests by name, then by any word', () => {
    expect(suggest(people, 'ad').map((p) => p.userId)).toEqual(['1', '3'])
    expect(suggest(people, 'sv').map((p) => p.userId)).toEqual(['2'])
    expect(suggest(people, '')).toHaveLength(3)
  })

  test('inserts and keeps only mentions still in the text', () => {
    const r = insertMention('hi @Ad!', 3, 6, people[0])
    expect(r).toEqual({ text: 'hi @Ada Lovelace !', caret: 17 })
    expect(mentionedIn(r.text, [people[0], people[1]])).toEqual(['1'])
  })

  test('splits text for display', () => {
    expect(splitMentions('to @Bo Svensson and @Nobody', ['Bo Svensson'])).toEqual([
      { text: 'to ', mention: false },
      { text: '@Bo Svensson', mention: true },
      { text: ' and @Nobody', mention: false },
    ])
  })
})
