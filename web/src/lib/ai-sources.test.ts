import { describe, expect, test } from 'bun:test'
import type { AiSource } from '../../../src/organizer/recording-ai-types'
import { citedSources, sourceTime } from './ai-sources'

const source = (id: string, extra: Partial<AiSource> = {}): AiSource => ({ id, recordingId: 'rec-1', title: `Title ${id}`, versionId: null, origin: 'generated', start: null, text: '', hash: '', ...extra })

describe('sourceTime', () => {
  test('is empty for a source without a start time', () => {
    expect(sourceTime(null)).toBe('')
    expect(sourceTime(null, 30)).toBe('')
  })
  test('shows the start alone when there is no later end', () => {
    expect(sourceTime(65)).toBe('1:05')
    expect(sourceTime(65, null)).toBe('1:05')
    expect(sourceTime(65, 65)).toBe('1:05')
    expect(sourceTime(65, 10)).toBe('1:05')
  })
  test('shows a range when the passage ends later', () => {
    expect(sourceTime(0, 12)).toBe('0:00–0:12')
    expect(sourceTime(65, 3725)).toBe('1:05–1:02:05')
  })
})

describe('citedSources', () => {
  test('pairs each citation with its source, in citation order', () => {
    const s1 = source('S1', { start: 5 }), s2 = source('S2')
    const rows = citedSources({ sources: [s1, s2], citations: [{ sourceId: 'S2', quote: 'second' }, { sourceId: 'S1', quote: 'first' }, { sourceId: 'S2', quote: 'again' }] })
    expect(rows).toEqual([{ source: s2, quote: 'second' }, { source: s1, quote: 'first' }, { source: s2, quote: 'again' }])
  })
  test('leaves out a citation whose source is missing', () => {
    const s1 = source('S1')
    expect(citedSources({ sources: [s1], citations: [{ sourceId: 'S9', quote: 'lost' }, { sourceId: 'S1', quote: 'kept' }] })).toEqual([{ source: s1, quote: 'kept' }])
  })
  test('is empty for an answer without citations', () => {
    expect(citedSources({ sources: [source('S1')], citations: [] })).toEqual([])
  })
})
