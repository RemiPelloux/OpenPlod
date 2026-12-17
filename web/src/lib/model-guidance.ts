import { t } from '@/i18n'

export type ModelSuitability = 'good' | 'caution' | 'unsuitable'

export type ModelHint = {
  suitability: ModelSuitability
  message: string
}

/**
 * Plain-language suitability guidance for a Text AI model ID (local or cloud).
 * Helps users avoid selecting embedding, reranker, or OCR-only models for chat and summaries.
 */
export function modelGuidance(model: string): ModelHint | null {
  const id = model.trim().toLowerCase()
  if (!id) return null
  if (/embed|bge-|nomic-embed|e5-|mxbai-embed/.test(id)) {
    return {
      suitability: 'unsuitable',
      message: t('Not suitable for summaries or chat: this is an embedding model for vector search only.'),
    }
  }
  if (/rerank/.test(id)) {
    return {
      suitability: 'unsuitable',
      message: t('Not suitable for summaries or chat: this is a reranker model for search scoring only.'),
    }
  }
  if (/\bocr\b|-ocr|deepseek-ocr/.test(id)) {
    return {
      suitability: 'unsuitable',
      message: t('Not suitable for meeting summaries: this model is specialized for OCR (reading text from images).'),
    }
  }
  if (/coder|codellama|starcoder|codestral/.test(id)) {
    return {
      suitability: 'caution',
      message: t('Code-specialized model: works for transcripts, but a general-purpose chat model usually writes better summaries.'),
    }
  }
  const sizeMatch = id.match(/(?:^|[-_:/])(\d+(?:\.\d+)?)b(?=$|[-_:/])/)
  if (sizeMatch) {
    const billions = Number(sizeMatch[1])
    if (billions > 0 && billions <= 4) {
      return {
        suitability: 'caution',
        message: t('Compact local model: fast and light on memory, best for short recordings. For long meetings, a 7B+ chat model is more reliable.'),
      }
    }
    if (billions >= 7) {
      return {
        suitability: 'good',
        message: t('Well suited for meeting summaries, structured documents, and multi-recording Q&A.'),
      }
    }
  }
  return {
    suitability: 'good',
    message: t('Suitable for summaries, structured documents, and recording Q&A.'),
  }
}

export function isNonChatModel(model: string): boolean {
  return modelGuidance(model)?.suitability === 'unsuitable'
}
