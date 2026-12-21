import { describe, expect, test } from 'bun:test'
import { applySavedRenames, type SavedRename } from './pending-renames'

const row = (id: string, title: string, revision: number, extra: Record<string, unknown> = {}) => ({ id, title, revision, ...extra })

describe('applySavedRenames', () => {
  test('returns the rows untouched when nothing was renamed', () => {
    const rows = [row('a', 'Old', 1)]
    expect(applySavedRenames(rows, new Map())).toBe(rows)
  })

  test('a list read that started before the rename keeps the new title and revision', () => {
    const saved = new Map<string, SavedRename>([['a', { title: 'New', revision: 2 }]])
    const rows = applySavedRenames([row('a', 'Old', 1, { transcript: 'text' }), row('b', 'Other', 5)], saved)
    expect(rows).toEqual([row('a', 'New', 2, { transcript: 'text' }), row('b', 'Other', 5)])
    expect(saved.has('a')).toBe(true)
  })

  test('a row at the saved revision settles the rename', () => {
    const saved = new Map<string, SavedRename>([['a', { title: 'New', revision: 2 }]])
    expect(applySavedRenames([row('a', 'New', 2)], saved)).toEqual([row('a', 'New', 2)])
    expect(saved.size).toBe(0)
  })

  test('a newer change on the server wins over the saved rename', () => {
    const saved = new Map<string, SavedRename>([['a', { title: 'New', revision: 2 }]])
    expect(applySavedRenames([row('a', 'Renamed elsewhere', 3)], saved)).toEqual([row('a', 'Renamed elsewhere', 3)])
    expect(saved.size).toBe(0)
  })

  test('a rename of a recording that is not in the rows stays for a later read', () => {
    const saved = new Map<string, SavedRename>([['a', { title: 'New', revision: 2 }]])
    expect(applySavedRenames([row('b', 'Other', 1)], saved)).toEqual([row('b', 'Other', 1)])
    expect(saved.has('a')).toBe(true)
  })
})
