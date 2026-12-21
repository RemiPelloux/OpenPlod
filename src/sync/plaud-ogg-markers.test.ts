import { describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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

type Library = { db: Database; store: RecordingBookmarks; recordingId: string; dir: string };

/** A 300 s recording in a throwaway library; `markerMsList` null leaves it without an Ogg. */
function withRecording(markerMsList: number[] | null, run: (library: Library) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'openplod-ptag-'));
  const db = new Database(':memory:');
  const recordingId = crypto.randomUUID();
  try {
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
    const filePath = join(dir, markerMsList ? 'sample.ogg' : 'sample.mp3');
    if (markerMsList) writeFileSync(filePath, buildSyntheticPlaudOgg(markerMsList));
    db.query('INSERT INTO recordings(id, file_path, duration_seconds) VALUES(?, ?, ?)').run(recordingId, filePath, 300);
    run({ db, store: new RecordingBookmarks(db), recordingId, dir });
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

function setTranscript({ db, recordingId }: Library, segments: Array<{ start: number; end: number; text: string }>) {
  db.query('DELETE FROM transcripts WHERE recording_id = ?').run(recordingId);
  db.query('INSERT INTO transcripts(id, recording_id, segments, created_at) VALUES(?, ?, ?, ?)').run(
    crypto.randomUUID(),
    recordingId,
    JSON.stringify(segments),
    new Date().toISOString(),
  );
}

function rows({ store, recordingId }: Library) {
  const list = store.list(recordingId) as Array<{ id: string; seconds: number; label: string; source: string }>;
  return list.map((row) => [row.seconds, row.label, row.source]);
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
  test('builds a concise chapter heading and strips spoken filler words', () => {
    const label = describeMarkerFromTranscript(
      60,
      [
        { start: 10, end: 20, text: 'Unrelated introduction.' },
        { start: 59, end: 68, text: 'Also, ähm, Decision: move Q3 release to October 15.' },
        { start: 69, end: 76, text: 'Everyone agreed on the updated timeline.' },
      ],
      0,
    );
    expect(label).toBe('Decision: move Q3 release to October 15');
  });

  test('falls back to numbered highlight label without transcript', () => {
    expect(describeMarkerFromTranscript(42, [], 2)).toBe('Plaud Highlight #3');
  });

  test('falls back to the numbered label when the nearby text cleans up to nothing', () => {
    expect(describeMarkerFromTranscript(30, [{ start: 29, end: 36, text: '...' }], 0)).toBe('Plaud Highlight #1');
    expect(describeMarkerFromTranscript(30, [{ start: 29, end: 36, text: '.'.repeat(80) }], 4)).toBe('Plaud Highlight #5');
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
      const after = store.list(recordingId) as Array<{ seconds: number; label: string; source?: string }>;
      expect(after.map((b) => [b.seconds, b.label, b.source])).toEqual([
        [30, 'Budget approved for phase two', 'plaud'],
        [125, 'Action item: send contract draft Friday', 'plaud'],
      ]);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('imports every marker when the text near one of them is only punctuation', () => {
    withRecording([30_000, 125_000], (library) => {
      setTranscript(library, [
        { start: 29, end: 36, text: '...' },
        { start: 124, end: 132, text: 'Action item: send contract draft Friday.' },
      ]);
      syncPlaudHardwareMarkers(library.db, library.store, library.recordingId);
      expect(rows(library)).toEqual([
        [30, 'Plaud Highlight #1', 'plaud'],
        [125, 'Action item: send contract draft Friday', 'plaud'],
      ]);
    });
  });

  test('never stores an empty label when a later transcript has only punctuation near a marker', () => {
    withRecording([30_000], (library) => {
      syncPlaudHardwareMarkers(library.db, library.store, library.recordingId);
      setTranscript(library, [{ start: 29, end: 36, text: '...' }]);
      syncPlaudHardwareMarkers(library.db, library.store, library.recordingId);
      expect(rows(library)).toEqual([[30, 'Plaud Highlight #1', 'plaud']]);
    });
  });

  test('upgrades a numbered label once a later transcript has text near that marker', () => {
    withRecording([30_000, 125_000], (library) => {
      syncPlaudHardwareMarkers(library.db, library.store, library.recordingId);
      setTranscript(library, [{ start: 29, end: 36, text: 'Budget approved for phase two.' }]);
      syncPlaudHardwareMarkers(library.db, library.store, library.recordingId);
      expect(rows(library)).toEqual([
        [30, 'Budget approved for phase two', 'plaud'],
        [125, 'Plaud Highlight #2', 'plaud'],
      ]);

      setTranscript(library, [
        { start: 29, end: 36, text: 'Budget approved for phase two.' },
        { start: 124, end: 132, text: 'Action item: send contract draft Friday.' },
      ]);
      syncPlaudHardwareMarkers(library.db, library.store, library.recordingId);
      expect(rows(library)).toEqual([
        [30, 'Budget approved for phase two', 'plaud'],
        [125, 'Action item: send contract draft Friday', 'plaud'],
      ]);
    });
  });

  test('checks a scan again that an earlier version recorded as complete', () => {
    withRecording([30_000], (library) => {
      syncPlaudHardwareMarkers(library.db, library.store, library.recordingId);
      library.db.query('UPDATE plaud_marker_scans SET enriched = 2 WHERE recording_id = ?').run(library.recordingId);
      setTranscript(library, [{ start: 29, end: 36, text: 'Budget approved for phase two.' }]);
      syncPlaudHardwareMarkers(library.db, library.store, library.recordingId);
      expect(rows(library)).toEqual([[30, 'Budget approved for phase two', 'plaud']]);
    });
  });

  test('leaves a manual bookmark alone even when its label looks like an imported one', () => {
    withRecording([30_000], (library) => {
      library.store.add(library.recordingId, { id: crypto.randomUUID(), seconds: 200, label: 'Plaud Highlight #1' });
      library.store.add(library.recordingId, { id: crypto.randomUUID(), seconds: 250, label: 'Plaud · my own note' });
      syncPlaudHardwareMarkers(library.db, library.store, library.recordingId);
      setTranscript(library, [
        { start: 29, end: 36, text: 'Budget approved for phase two.' },
        { start: 199, end: 206, text: 'Hiring plan for the next quarter.' },
        { start: 249, end: 256, text: 'Closing remarks and next meeting.' },
      ]);
      syncPlaudHardwareMarkers(library.db, library.store, library.recordingId);
      expect(rows(library)).toEqual([
        [30, 'Budget approved for phase two', 'plaud'],
        [200, 'Plaud Highlight #1', 'manual'],
        [250, 'Plaud · my own note', 'manual'],
      ]);
    });
  });

  test('keeps the number of a marker without nearby text after another marker was renamed', () => {
    withRecording([30_000, 125_000], (library) => {
      syncPlaudHardwareMarkers(library.db, library.store, library.recordingId);
      const first = (library.store.list(library.recordingId) as Array<{ id: string }>)[0];
      library.store.rename(library.recordingId, first.id, { label: 'Decision' });
      setTranscript(library, [{ start: 250, end: 258, text: 'Closing remarks and next meeting.' }]);
      syncPlaudHardwareMarkers(library.db, library.store, library.recordingId);
      expect(rows(library)).toEqual([
        [30, 'Decision', 'plaud'],
        [125, 'Plaud Highlight #2', 'plaud'],
      ]);
    });
  });

  test('imports two close markers again after the first attempt was interrupted', () => {
    class InterruptedBookmarks extends RecordingBookmarks {
      private adds = 0;
      add(recordingId: string, input: unknown) {
        if (++this.adds === 2) throw new Error('interrupted');
        return super.add(recordingId, input);
      }
    }
    withRecording([30_000, 32_000], (library) => {
      const store = new InterruptedBookmarks(library.db);
      expect(() => syncPlaudHardwareMarkers(library.db, store, library.recordingId)).toThrow('interrupted');
      // Nothing of a failed attempt stays behind.
      expect(rows(library)).toEqual([]);
      syncPlaudHardwareMarkers(library.db, store, library.recordingId);
      syncPlaudHardwareMarkers(library.db, store, library.recordingId);
      expect(rows(library)).toEqual([
        [30, 'Plaud Highlight #1', 'plaud'],
        [32, 'Plaud Highlight #2', 'plaud'],
      ]);
    });
  });

  test('tells its own earlier markers apart by time and keeps off a spot the user bookmarked', () => {
    withRecording([30_000, 32_000, 101_000], (library) => {
      // Left behind by an import that stopped after its first marker.
      library.store.add(library.recordingId, { id: crypto.randomUUID(), seconds: 30, label: 'Plaud Highlight #1', source: 'plaud' });
      library.store.add(library.recordingId, { id: crypto.randomUUID(), seconds: 100, label: 'My note' });
      syncPlaudHardwareMarkers(library.db, library.store, library.recordingId);
      expect(rows(library)).toEqual([
        [30, 'Plaud Highlight #1', 'plaud'],
        [32, 'Plaud Highlight #2', 'plaud'],
        [100, 'My note', 'manual'],
      ]);
    });
  });

  test('imports the markers of an Ogg that is attached after the first bookmark request', () => {
    withRecording(null, (library) => {
      syncPlaudHardwareMarkers(library.db, library.store, library.recordingId);
      expect(rows(library)).toEqual([]);

      const originals = join(library.dir, 'originals', library.recordingId);
      mkdirSync(originals, { recursive: true });
      writeFileSync(join(originals, 'decoded-original.ogg'), buildSyntheticPlaudOgg([30_000, 125_000]));
      syncPlaudHardwareMarkers(library.db, library.store, library.recordingId);
      syncPlaudHardwareMarkers(library.db, library.store, library.recordingId);
      expect(rows(library)).toEqual([
        [30, 'Plaud Highlight #1', 'plaud'],
        [125, 'Plaud Highlight #2', 'plaud'],
      ]);
    });
  });
});
