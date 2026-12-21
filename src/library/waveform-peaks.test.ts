import { describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { computePeaksFromPcm16, createPeakAccumulator, getOrComputeWaveformPeaks } from './waveform-peaks';

/** Mono 16-bit WAV that is silent except for a 100 Hz tone between `from` and `to` seconds. */
function wavWithTone(seconds: number, from: number, to: number, sampleRate = 8000): Buffer {
  const samples = seconds * sampleRate;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write('RIFF', 0, 'ascii');
  wav.writeUInt32LE(36 + samples * 2, 4);
  wav.write('WAVEfmt ', 8, 'ascii');
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); // PCM
  wav.writeUInt16LE(1, 22); // mono
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36, 'ascii');
  wav.writeUInt32LE(samples * 2, 40);
  for (let i = from * sampleRate; i < to * sampleRate; i++) {
    wav.writeInt16LE(Math.round(20000 * Math.sin((2 * Math.PI * 100 * i) / sampleRate)), 44 + i * 2);
  }
  return wav;
}

describe('computePeaksFromPcm16', () => {
  test('normalizes signed 16-bit PCM amplitudes into [0, 1] buckets', () => {
    const buffer = new ArrayBuffer(8 * 2);
    const view = new DataView(buffer);
    const samples = [0, 8192, -16384, 4096, 32767, -1000, 0, 16384];
    samples.forEach((value, idx) => view.setInt16(idx * 2, value, true));

    const peaks = computePeaksFromPcm16(new Uint8Array(buffer), 4);
    expect(peaks).toEqual([0.25, 0.5, 1, 0.5]);
  });

  test('returns empty array for empty PCM input', () => {
    expect(computePeaksFromPcm16(new Uint8Array(0), 64)).toEqual([]);
  });
});

describe('createPeakAccumulator', () => {
  test('gives the same bars when a sample is split across chunks', () => {
    const pcm = Buffer.alloc(8 * 2);
    [0, 8192, -16384, 4096, 32767, -1000, 0, 16384].forEach((value, idx) => pcm.writeInt16LE(value, idx * 2));

    const accumulator = createPeakAccumulator(4);
    for (let offset = 0; offset < pcm.length; offset += 3) accumulator.push(pcm.subarray(offset, offset + 3));
    expect(accumulator.finish()).toEqual({ peaks: [0.25, 0.5, 1, 0.5], totalSamples: 8 });
  });

  test('places bars by the length of the stream, which it only learns at the end', () => {
    // 20 s at 800 Hz, silent except for 5.0 s to 5.5 s.
    const pcm = Buffer.alloc(16000 * 2);
    for (let i = 4000; i < 4400; i++) pcm.writeInt16LE(i % 2 ? 12000 : -12000, i * 2);

    const accumulator = createPeakAccumulator(240);
    for (let offset = 0; offset < pcm.length; offset += 1001) accumulator.push(pcm.subarray(offset, offset + 1001));
    const { peaks, totalSamples } = accumulator.finish();

    expect(totalSamples).toBe(16000);
    expect(peaks).toHaveLength(240);
    // A quarter of the way in: bars 60 to 65 of 240, and nothing anywhere else.
    expect(peaks.flatMap((value, bar) => (value > 0 ? [bar] : []))).toEqual([60, 61, 62, 63, 64, 65]);
  });
});

describe('getOrComputeWaveformPeaks', () => {
  // The decode itself needs FFmpeg; the binning is covered without it above.
  test.skipIf(!Bun.which('ffmpeg'))('places peaks on the audio timeline when the stored duration is shorter', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'openplod-peaks-'));
    const db = new Database(':memory:');
    try {
      const filePath = join(dir, 'speech-ends-early.wav');
      writeFileSync(filePath, wavWithTone(20, 5, 5.5));
      const recordingId = crypto.randomUUID();
      db.exec("CREATE TABLE recordings(id TEXT PRIMARY KEY, file_path TEXT NOT NULL, duration_seconds REAL, retention_state TEXT NOT NULL DEFAULT 'active')");
      // 20 s of audio whose last speech segment ended at 10 s.
      db.query('INSERT INTO recordings(id, file_path, duration_seconds) VALUES(?, ?, ?)').run(recordingId, filePath, 10);

      const result = await getOrComputeWaveformPeaks(db, recordingId);
      expect(result?.duration).toBeCloseTo(20, 0);
      const peaks = result?.peaks ?? [];
      expect(peaks).toHaveLength(240);
      // 5 s of 20 s is a quarter of the way in: bar 60 of 240.
      const loudest = peaks.indexOf(Math.max(...peaks));
      expect(loudest).toBeGreaterThanOrEqual(59);
      expect(loudest).toBeLessThanOrEqual(67);
      expect(Math.max(...peaks.slice(72))).toBeLessThan(0.05);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
