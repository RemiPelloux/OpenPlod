import { describe, expect, test } from 'bun:test'
import { createBookmarkReadGuard } from './bookmarks'

describe('createBookmarkReadGuard', () => {
  test('lets an answer through when nothing newer arrived', () => {
    const reads = createBookmarkReadGuard()
    const isCurrent = reads.begin()
    expect(isCurrent()).toBe(true)
  })

  test('rejects the answer of a GET that a mutation or change event overtook', () => {
    const reads = createBookmarkReadGuard()
    const isCurrent = reads.begin()
    reads.invalidate()
    expect(isCurrent()).toBe(false)
  })

  test('lets only the latest of several GETs through', () => {
    const reads = createBookmarkReadGuard()
    const first = reads.begin()
    const second = reads.begin()
    expect(first()).toBe(false)
    expect(second()).toBe(true)
  })

  test('accepts a GET that starts after the newer rows arrived', () => {
    const reads = createBookmarkReadGuard()
    reads.invalidate()
    const isCurrent = reads.begin()
    expect(isCurrent()).toBe(true)
  })
})
