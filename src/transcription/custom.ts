import { readFile } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { z } from 'zod';
import { customEndpoint } from '../ai/config';
import { reportedUsage } from '../ai/text';
import { transcriptionFailure } from './openai';
import type { TranscriptionEngine, TranscriptionOptions, TranscriptionResult } from './types';

const ALLOWED_EXTENSIONS = new Set(['wav', 'm4a', 'mp3', 'mp4', 'mpeg', 'mpga', 'flac', 'ogg', 'webm', 'aac']);

const segmentSchema = z.object({
  start: z.number().finite().nonnegative(),
  end: z.number().finite().nonnegative(),
  text: z.string(),
  speaker: z.union([z.string(), z.number()]).optional().nullable(),
}).refine(s => s.end >= s.start);

const responseSchema = z.object({
  text: z.string().optional(),
  segments: z.array(segmentSchema).optional(),
  utterances: z.array(segmentSchema).optional(),
  duration: z.number().finite().nonnegative().optional(),
  language: z.string().optional(),
  usage: z.unknown().optional(),
});

/**
 * OpenAI-compatible custom speech transcription adapter (`/audio/transcriptions`).
 * Supports loopback local servers (even in local-only mode) and HTTPS remote endpoints.
 * When speaker labels (`diarize`) are requested, sends `response_format=diarized_json`
 * and fails explicitly if the server returns segments without speaker identities.
 */
export class CustomSpeechEngine implements TranscriptionEngine {
  readonly name = 'custom';
  constructor(
    private baseUrl?: string,
    private key?: string,
    private fetcher: typeof fetch = fetch,
  ) {}

  private resolvedBase(): { base: string; loopback: boolean } | null {
    const raw = this.baseUrl?.trim();
    if (!raw) return null;
    try { return customEndpoint(raw); } catch { return null; }
  }

  isAvailable(): boolean {
    return Boolean(this.resolvedBase());
  }

  isLoopback(): boolean {
    return Boolean(this.resolvedBase()?.loopback);
  }

  async transcribeFile(path: string, options?: TranscriptionOptions): Promise<TranscriptionResult> {
    const extension = extname(path).slice(1).toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(extension)) {
      return transcriptionFailure(this.name, 'Unsupported audio format for custom transcription endpoint.');
    }
    return this.transcribeBuffer(await readFile(path), Bun.file(path).type || 'application/octet-stream', options, basename(path));
  }

  async transcribeBuffer(buffer: Buffer, mimetype: string, options: TranscriptionOptions = {}, filename = 'recording.wav'): Promise<TranscriptionResult> {
    const endpoint = this.resolvedBase();
    if (!endpoint) return transcriptionFailure(this.name, 'Enter a valid custom endpoint URL in AI settings.');
    const model = options.model?.trim();
    if (!model) return transcriptionFailure(this.name, 'Enter or select a model name for the custom transcription endpoint.');

    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(buffer)], { type: mimetype }), filename);
    form.append('model', model);
    if (options.diarize) {
      form.append('response_format', 'diarized_json');
    } else {
      form.append('response_format', 'verbose_json');
      form.append('timestamp_granularities[]', 'segment');
    }
    if (options.language && options.language !== 'auto') form.append('language', options.language);
    const prompt = [options.prompt?.trim(), options.vocabulary?.join(', ')].filter(Boolean).join('\n');
    if (prompt) form.append('prompt', prompt);

    const headers: Record<string, string> = {};
    if (this.key?.trim()) headers.Authorization = `Bearer ${this.key.trim()}`;
    const signal = AbortSignal.any([AbortSignal.timeout(300000), ...(options.signal ? [options.signal] : [])]);
    try {
      signal.throwIfAborted();
      options.onCheckpoint?.({ phase: 'submitting' });
      const response = await this.fetcher(`${endpoint.base}/audio/transcriptions`, {
        method: 'POST',
        redirect: 'error',
        headers,
        body: form,
        signal,
      });
      if (!response.ok) {
        return transcriptionFailure(
          this.name,
          options.diarize
            ? `Custom endpoint rejected diarized_json transcription (HTTP ${response.status}). Disable speaker labels or use a diarization-capable model.`
            : `Custom transcription failed (HTTP ${response.status}).`,
        );
      }
      const payload = responseSchema.parse(await response.json());
      signal.throwIfAborted();

      const rawSegments = payload.segments ?? payload.utterances ?? [];
      const speakerIndex = new Map<string, number>();
      const segments = rawSegments.map(s => {
        const rawSpeaker = s.speaker !== undefined && s.speaker !== null ? String(s.speaker).trim() : '';
        let speaker: number | undefined;
        if (rawSpeaker !== '') {
          if (!speakerIndex.has(rawSpeaker)) speakerIndex.set(rawSpeaker, speakerIndex.size);
          speaker = speakerIndex.get(rawSpeaker);
        }
        return {
          start: s.start,
          end: s.end,
          text: s.text,
          confidence: null,
          ...(speaker !== undefined ? { speaker } : {}),
        };
      });
      if (options.diarize && speakerIndex.size === 0) {
        return transcriptionFailure(
          this.name,
          'The custom transcription model did not return speaker labels (diarized_json). Disable speaker labels or choose a diarization-capable model.',
        );
      }

      const fullText = (payload.text ?? segments.map(s => s.text.trim()).filter(Boolean).join(' ')).trim();
      if (!fullText && !segments.length) {
        return transcriptionFailure(this.name, 'Custom endpoint returned an empty transcription.');
      }
      return {
        success: true,
        engine: this.name,
        fullText,
        segments,
        wordCount: fullText.split(/\s+/).filter(Boolean).length,
        confidence: null,
        speakerCount: speakerIndex.size > 0 ? speakerIndex.size : null,
        duration: payload.duration ?? segments.at(-1)?.end ?? 0,
        metadata: { model, language: payload.language ?? null, usage: reportedUsage(payload.usage) },
      };
    } catch {
      return transcriptionFailure(
        this.name,
        signal.aborted
          ? 'Custom transcription cancelled or timed out. Check the endpoint before retrying.'
          : 'Custom endpoint returned an invalid transcription response or could not be reached.',
      );
    }
  }
}
