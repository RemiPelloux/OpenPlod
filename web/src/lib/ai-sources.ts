import type { AiAnswer, AiSource } from '../../../src/organizer/recording-ai-types'
import { formatDuration } from './utils'

/** Where a cited passage sits in the recording: its start, and its end when that is later. */
export const sourceTime = (start: number | null, end?: number | null) => start === null ? '' : `${formatDuration(start)}${end !== null && end !== undefined && end > start ? `–${formatDuration(end)}` : ''}`

/**
 * The citations of an answer, each with the source its `[S1]` marker points to.
 *
 * A citation without a matching source is left out: the list is shown wherever
 * an answer is, and one bad reference must not take the whole answer down.
 */
export function citedSources(answer: Pick<AiAnswer, 'citations' | 'sources'>): { source: AiSource; quote: string }[] {
  return answer.citations.flatMap(citation => {
    const source = answer.sources.find(candidate => candidate.id === citation.sourceId)
    return source ? [{ source, quote: citation.quote }] : []
  })
}
