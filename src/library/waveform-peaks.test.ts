import { describe, expect, test } from 'bun:test';
import { computePeaksFromPcm16 } from './waveform-peaks';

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
