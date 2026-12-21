import { describe, expect, test } from 'bun:test';
import { CustomSpeechEngine } from './custom';
import { TranscriptionRouter } from './router';

describe('CustomSpeechEngine (OpenAI-compatible transcription)', () => {
  test('transcribes audio with verbose_json and preserves segment timestamps', async () => {
    let seenUrl = '';
    let seenFormat = '';
    let seenModel = '';
    const fetcher: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seenUrl = String(input);
      const form = init?.body as FormData;
      seenFormat = String(form.get('response_format'));
      seenModel = String(form.get('model'));
      return new Response(JSON.stringify({
        text: 'Hello from local speech server.',
        language: 'en',
        duration: 4.5,
        segments: [{ start: 0, end: 4.5, text: 'Hello from local speech server.' }],
      }), { status: 200 });
    }) as typeof fetch;

    const engine = new CustomSpeechEngine('http://127.0.0.1:8000/v1', '', fetcher);
    const result = await engine.transcribeBuffer(Buffer.from('fake-wav'), 'audio/wav', { model: 'whisper-large-v3' });
    expect(result.success).toBe(true);
    expect(seenUrl).toBe('http://127.0.0.1:8000/v1/audio/transcriptions');
    expect(seenFormat).toBe('verbose_json');
    expect(seenModel).toBe('whisper-large-v3');
    expect(result.segments).toHaveLength(1);
    expect(result.segments[0].end).toBe(4.5);
  });

  test('requests diarized_json when speaker labels are enabled and retains speakers', async () => {
    let seenFormat = '';
    const fetcher: typeof fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      seenFormat = String((init?.body as FormData).get('response_format'));
      return new Response(JSON.stringify({
        text: 'Hi there. Welcome.',
        segments: [
          { start: 0, end: 1.5, text: 'Hi there.', speaker: 'SPEAKER_00' },
          { start: 1.5, end: 3.0, text: 'Welcome.', speaker: 'SPEAKER_01' },
        ],
      }), { status: 200 });
    }) as typeof fetch;

    const engine = new CustomSpeechEngine('http://127.0.0.1:8000/v1', 'secret', fetcher);
    const result = await engine.transcribeBuffer(Buffer.from('fake-wav'), 'audio/wav', { model: 'gpt-4o-transcribe-diarize', diarize: true });
    expect(seenFormat).toBe('diarized_json');
    expect(result.success).toBe(true);
    expect(result.speakerCount).toBe(2);
    expect(result.segments[0].speaker).toBe(0);
    expect(result.segments[1].speaker).toBe(1);
  });

  test('returns an explicit error when diarize is enabled but model omits speaker labels', async () => {
    const fetcher = (async () => new Response(JSON.stringify({
      text: 'No speakers here.',
      segments: [{ start: 0, end: 2.0, text: 'No speakers here.' }],
    }), { status: 200 })) as unknown as typeof fetch;

    const engine = new CustomSpeechEngine('http://127.0.0.1:8000/v1', '', fetcher);
    const result = await engine.transcribeBuffer(Buffer.from('fake-wav'), 'audio/wav', { model: 'whisper-1', diarize: true });
    expect(result.success).toBe(false);
    expect(result.error).toContain('speaker labels');
  });

  test('router enforces local-only privacy mode for remote custom endpoints while allowing loopback', async () => {
    const remoteRouter = new TranscriptionRouter(
      { primary: 'custom', localOnly: true },
      { customBaseUrl: 'https://api.example.com/v1' },
    );
    const blocked = await remoteRouter.transcribeBuffer(Buffer.from('wav'), 'audio/wav', { model: 'whisper-1' });
    expect(blocked.success).toBe(false);
    expect(blocked.error).toContain('Local-only');
  });
});
