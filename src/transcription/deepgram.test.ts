import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DeepgramEngine } from './deepgram';
import { withoutPlaudStream } from './plaud-ogg';

/** One Ogg page. The checksum is left at zero because pages are only copied. */
function page(serial: number, body: string, flags = 0): Buffer {
  const header = Buffer.alloc(27);
  header.write('OggS', 0, 'latin1'); header.writeUInt8(flags, 5); header.writeUInt32LE(serial, 14);
  const lacing: number[] = [];
  let rest = body.length;
  while (rest >= 255) { lacing.push(255); rest -= 255; }
  lacing.push(rest);
  header.writeUInt8(lacing.length, 26);
  return Buffer.concat([header, Buffer.from(lacing), Buffer.from(body, 'latin1')]);
}
const head = page(1, 'OpusHead', 2), tags = page(1, 'OpusTags'), audio = page(1, 'x'.repeat(600)), last = page(1, 'end', 4);
const marker = page(2, `PLAUD.AI${'\0'.repeat(292)}`, 2), markerData = page(2, '\0'.repeat(23), 4);

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

describe('withoutPlaudStream', () => {
  test('drops only the Plaud stream and copies every other page unchanged', () => {
    expect(withoutPlaudStream(Buffer.concat([head, marker, tags, audio, last, markerData]))).toEqual(Buffer.concat([head, tags, audio, last]));
  });
  test('leaves other files alone', () => {
    const plain = Buffer.concat([head, tags, audio, last]);
    const truncated = Buffer.concat([head, marker, tags, audio.subarray(0, 100)]);
    for (const file of [plain, truncated, Buffer.from('ID3 audio'), Buffer.alloc(0), marker]) expect(withoutPlaudStream(file)).toBe(file);
  });
});

test('sends clean audio to Deepgram, keeps the original file and records the model used', async () => {
  const root = mkdtempSync(join(tmpdir(), 'openplod-deepgram-'));
  try {
    const original = Buffer.concat([head, marker, tags, audio, last, markerData]);
    const path = join(root, 'recording.ogg');
    writeFileSync(path, original);
    let sent: Buffer | null = null;
    globalThis.fetch = (async (_url: unknown, init: RequestInit) => {
      sent = Buffer.from(init.body as Uint8Array);
      return Response.json({ results: { channels: [{ alternatives: [{ transcript: 'Hello', words: [] }] }] } });
    }) as unknown as typeof fetch;
    const engine = new DeepgramEngine('key');
    expect(await engine.transcribeFile(path, { model: 'nova-3' })).toMatchObject({ success: true, metadata: { model: 'nova-3' } });
    expect(sent!).toEqual(Buffer.concat([head, tags, audio, last]));
    expect(readFileSync(path)).toEqual(original);
    expect((await engine.transcribeFile(path)).metadata?.model).toBe('nova-2');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
