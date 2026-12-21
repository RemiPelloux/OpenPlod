/** Inline AI questions asked from the recording preview. */
export type InlineAiRequest = {
  id: string
  conversationId: string
  recordingIds: string[]
  question: string
  consent: true
  expectedProvider?: string
}

/**
 * The request for one inline question, or null when it must not be sent.
 *
 * Nothing leaves the device until the user has allowed it in this panel: the
 * preview used to send `consent: true` for every action, which skipped the
 * guard the AI page applies. An unknown provider is omitted, not sent as an
 * empty string; the server rejects '' and resolves its default when the field
 * is absent.
 */
export function buildInlineAiRequest(input: {
  id: string
  conversationId: string
  recordingId: string
  question: string
  consent: boolean
  provider: string
}): InlineAiRequest | null {
  const question = input.question.trim()
  if (!question || !input.consent) return null
  return {
    id: input.id,
    conversationId: input.conversationId,
    recordingIds: [input.recordingId],
    question,
    consent: true,
    ...(input.provider ? { expectedProvider: input.provider } : {}),
  }
}

/**
 * Composer text after a request finished: cleared only when the question that
 * was sent is the draft still in the composer. A fixed action (Summary, a
 * saved prompt) must not erase a question the user is still typing.
 */
export function composerAfterSend(draft: string, sent: string): string {
  return draft.trim() === sent.trim() ? '' : draft
}
