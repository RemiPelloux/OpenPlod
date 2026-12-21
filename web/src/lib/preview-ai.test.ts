import { describe, expect, test } from 'bun:test'
import { buildInlineAiRequest, composerAfterSend } from './preview-ai'

const base = { id: 'a1', conversationId: 'c1', recordingId: 'r1', question: ' Summarize this recording. ', provider: 'ollama' }

describe('buildInlineAiRequest', () => {
  test('sends nothing without consent', () => {
    expect(buildInlineAiRequest({ ...base, consent: false })).toBeNull()
  })

  test('sends nothing for an empty question', () => {
    expect(buildInlineAiRequest({ ...base, question: '   ', consent: true })).toBeNull()
  })

  test('builds the request for the one previewed recording once consent is given', () => {
    expect(buildInlineAiRequest({ ...base, consent: true })).toEqual({
      id: 'a1',
      conversationId: 'c1',
      recordingIds: ['r1'],
      question: 'Summarize this recording.',
      consent: true,
      expectedProvider: 'ollama',
    })
  })

  test('omits an unknown provider instead of sending an empty string', () => {
    const request = buildInlineAiRequest({ ...base, provider: '', consent: true })
    expect(request).not.toBeNull()
    expect('expectedProvider' in request!).toBe(false)
  })
})

describe('composerAfterSend', () => {
  test('clears the composer when its draft was the question sent', () => {
    expect(composerAfterSend(' What was decided? ', 'What was decided?')).toBe('')
  })

  test('keeps a draft the user typed while a fixed action ran', () => {
    expect(composerAfterSend('What was decided?', 'Summarize this recording with source citations.')).toBe('What was decided?')
  })

  test('keeps an empty composer empty', () => {
    expect(composerAfterSend('', 'Summarize this recording.')).toBe('')
  })
})
