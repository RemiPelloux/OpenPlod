import { describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RecordingBookmarks } from '../library/bookmarks';
import {
  describeMarkerFromTranscript,
  extractPlaudOggMarkersFromBuffer,
  syncPlaudHardwareMarkers,
} from './plaud-ogg-markers';

function buildOggPage(serial: number, seq: number, payload: Buffer): Buffer {
  const segments: number[] = [];
  let remaining = payload.length;
  while (remaining >= 255) {
    segments.push(255);
    remaining -= 255;
  }
  segments.push(remaining);

  const header = Buffer.alloc(27 + segments.length);
  header.write('OggS', 0, 'ascii');
  header[4] = 0; // version
  header[5] = seq === 0 ? 2 : 0; // BOS on first page
  header.writeUInt32LE(serial, 14);
  header.writeUInt32LE(seq, 18);
  header[26] = segments.length;
  for (let i = 0; i < segments.length; i++) {
    header[27 + i] = segments[i];
  }
  return Buffer.concat([header, payload]);
}

function buildPtagPayload(ms: number): Buffer {
  const payload = Buffer.alloc(23);
  payload.write('PTAG', 0, 'ascii');
  payload[4] = 0x01;
  payload[5] = 0x01;
  payload.writeUInt32LE(ms, 6);
  return payload;
}

function buildSyntheticPlaudOgg(markerMsList: number[]): Buffer {
  const opusHead = Buffer.from('OpusHead\x01\x01\x00\x00\x80\xbb\x00\x00', 'latin1');
  const plaudHeader = Buffer.alloc(32);
  plaudHeader.write('PLAUD.AI', 0, 'ascii');

  const pages: Buffer[] = [
    buildOggPage(0x03e9, 0, opusHead),
    buildOggPage(0x03ea, 0, plaudHeader),
  ];

  markerMsList.forEach((ms, idx) => {
    pages.push(buildOggPage(0x03ea, idx + 1, buildPtagPayload(ms)));
  });

  return Buffer.concat(pages);
}

describe('extractPlaudOggMarkersFromBuffer', () => {
  test('extracts sorted and deduplicated PTAG timestamps from PLAUD.AI stream', () => {
    const buffer = buildSyntheticPlaudOgg([120_500, 15_000, 15_800, 3_600_250]);
    expect(extractPlaudOggMarkersFromBuffer(buffer)).toEqual([15, 120.5, 3600.3]);
  });

  test('returns empty array for non-Plaud Ogg files', () => {
    const buffer = buildOggPage(0x03e9, 0, Buffer.from('OpusHead', 'ascii'));
    expect(extractPlaudOggMarkersFromBuffer(buffer)).toEqual([]);
  });
});

describe('describeMarkerFromTranscript', () => {
  test('builds a chapter description from surrounding transcript segments', () => {
    const label = describeMarkerFromTranscript(
      60,
      [
        { start: 10, end: 20, text: 'Unrelated introduction.' },
        { start: 59, end: 68, text: 'Decision: move Q3 release to October 15.' },
        { start: 69, end: 76, text: 'Everyone agreed on the updated timeline.' },
      ],
      0,
    );
    expect(label).toBe('Plaud · Decision: move Q3 release to October 15. Everyone agreed on the updated timeline.');
  });

  test('falls back to numbered highlight label without transcript', () => {
    expect(describeMarkerFromTranscript(42, [], 2)).toBe('Plaud Highlight #3');
  });
});

describe('syncPlaudHardwareMarkers', () => {
  test('imports PTAG markers idempotently and upgrades labels once transcript exists', () => {
    const dir = mkdtempSync(join(tmpdir(), 'openplod-ptag-'));
    const oggPath = join(dir, 'sample.ogg');
    writeFileSync(oggPath, buildSyntheticPlaudOgg([30_000, 125_000]));

    const db = new Database(':memory:');
    const recordingId = '11111111-1111-4111-8111-111111111111';
    db.exec(`
      CREATE TABLE recordings (
        id TEXT PRIMARY KEY,
        file_path TEXT NOT NULL,
        duration_seconds INTEGER,
        retention_state TEXT NOT NULL DEFAULT 'active'
      );
      CREATE TABLE transcripts (
        id TEXT PRIMARY KEY,
        recording_id TEXT NOT NULL,
        segments TEXT,
        created_at TEXT NOT NULL
      );
    `);
    db.query('INSERT INTO recordings(id, file_path, duration_seconds) VALUES(?, ?, ?)').run(recordingId, oggPath, 300);

    const store = new RecordingBookmarks(db);

    try {
      // First sync before transcription -> fallback labels
      syncPlaudHardwareMarkers(db, store, recordingId);
      const before = store.list(recordingId) as Array<{ seconds: number; label: string }>;
      expect(before.map((b) => [b.seconds, b.label])).toEqual([
        [30, 'Plaud Highlight #1'],
        [125, 'Plaud Highlight #2'],
      ]);

      // Second sync without transcript -> no duplicates
      syncPlaudHardwareMarkers(db, store, recordingId);
      expect((store.list(recordingId) as unknown[]).length).toBe(2);

      // Add transcript segments and re-sync -> upgrades fallback labels
      db.query('INSERT INTO transcripts(id, recording_id, segments, created_at) VALUES(?, ?, ?, ?)').run(
        '22222222-2222-4222-8222-222222222222',
        recordingId,
        JSON.stringify([
          { start: 29, end: 36, text: 'Budget approved for phase two.' },
          { start: 124, end: 132, text: 'Action item: send contract draft Friday.' },
        ]),
        new Date().toISOString(),
      );
      syncPlaudHardwareMarkers(db, store, recordingId);
      const after = store.list(recordingId) as Array<{ seconds: number; label: string }>;
      expect(after.map((b) => [b.seconds, b.label])).toEqual([
        [30, 'Plaud · Budget approved for phase two.'],
        [125, 'Plaud · Action item: send contract draft Friday.'],
      ]);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
