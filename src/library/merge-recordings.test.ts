import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';

const workDir = mkdtempSync(join(tmpdir(), 'openplod-merge-test-'));
const previousDatabaseUrl = process.env.DATABASE_URL;
const previousLibraryPath = process.env.OPENPLOD_LIBRARY_PATH;
process.env.DATABASE_URL = join(workDir, 'merge.db');
process.env.OPENPLOD_LIBRARY_PATH = join(workDir, 'recordings');

const { db } = await import('../db/client');
const { initializeDatabase } = await import('../db/setup');
const { recordings, transcripts } = await import('../db/schema');
const { importRecordingFile } = await import('./recording-library');
const { mergeRecordings } = await import('./merge-recordings');

describe('mergeRecordings', () => {
  beforeAll(() => {
    initializeDatabase();
  });

  afterAll(() => {
    if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousDatabaseUrl;
    if (previousLibraryPath === undefined) delete process.env.OPENPLOD_LIBRARY_PATH;
    else process.env.OPENPLOD_LIBRARY_PATH = previousLibraryPath;
    rmSync(workDir, { recursive: true, force: true });
  });

  test('merges recordings chronologically, archives originals in backup folder, writes merge note, and shifts transcript segments', async () => {
    const part1Wav = join(workDir, 'part1.wav');
    const part2Wav = join(workDir, 'part2.wav');
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-ar', '16000', '-ac', '1', part1Wav]);
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=660:duration=1', '-ar', '16000', '-ac', '1', part2Wav]);

    const { recording: first } = await importRecordingFile({
      sourcePath: part1Wav,
      originalFilename: 'Meeting_Part_1.wav',
      provenance: { sourceProvider: 'plaud', sourceTransport: 'ble', recordedAt: '2026-12-17T10:00:00.000Z' },
      metadata: { tags: ['Client'], notes: 'Note from part 1', durationMs: 1000 },
    });
    const { recording: second } = await importRecordingFile({
      sourcePath: part2Wav,
      originalFilename: 'Meeting_Part_2.wav',
      provenance: { sourceProvider: 'plaud', sourceTransport: 'ble', recordedAt: '2026-12-17T10:15:00.000Z' },
      metadata: { tags: ['Followup'], notes: 'Note from part 2', durationMs: 1000 },
    });

    await db.insert(transcripts).values([
      { recordingId: first.id, fullText: 'First segment text.', segments: [{ start: 0, end: 0.9, text: 'First segment text.' }], wordCount: 3 },
      { recordingId: second.id, fullText: 'Second segment text.', segments: [{ start: 0.1, end: 0.9, text: 'Second segment text.' }], wordCount: 3 },
    ]);

    // Pass out of chronological order to verify sorting and Unicode/umlaut preservation.
    const result = await mergeRecordings({ recordingIds: [second.id, first.id], title: 'Autoservice Löhn 17.12.2026' });

    expect(result.mergedCount).toBe(2);
    expect(result.sourceIds).toEqual([first.id, second.id]);
    expect(result.recording.originalFilename).toBe('Autoservice Löhn 17.12.2026.m4a');
    expect(result.recording.retentionState).toBe('active');
    expect(result.recording.status).toBe('complete');
    expect(existsSync(result.recording.filePath)).toBe(true);
    expect(result.recording.durationSeconds).toBeGreaterThanOrEqual(2);

    // Originals removed from active list (moved to trash).
    const [orig1] = await db.select().from(recordings).where(eq(recordings.id, first.id));
    const [orig2] = await db.select().from(recordings).where(eq(recordings.id, second.id));
    expect(orig1?.retentionState).toBe('trash');
    expect(orig2?.retentionState).toBe('trash');

    // Backup folder contains original audio copies and manifest.json.
    expect(existsSync(join(result.backupDirectory, '01-Meeting_Part_1.wav'))).toBe(true);
    expect(existsSync(join(result.backupDirectory, '02-Meeting_Part_2.wav'))).toBe(true);
    const manifest = JSON.parse(readFileSync(join(result.backupDirectory, 'manifest.json'), 'utf8'));
    expect(manifest.mergedRecordingId).toBe(result.recording.id);
    expect(manifest.parts).toHaveLength(2);

    // Merge note contains timestamp, source filenames, backup path, and original notes.
    expect(result.recording.notes).toContain('## Merge Summary');
    expect(result.recording.notes).toContain('Meeting_Part_1.wav');
    expect(result.recording.notes).toContain('Meeting_Part_2.wav');
    expect(result.recording.notes).toContain(result.backupDirectory);
    expect(result.recording.notes).toContain('Note from part 1');
    expect(result.recording.notes).toContain('Note from part 2');

    // Combined transcript has time-shifted segments.
    const [mergedTr] = await db.select().from(transcripts).where(eq(transcripts.recordingId, result.recording.id));
    expect(mergedTr?.fullText).toBe('First segment text.\n\nSecond segment text.');
    const segs = mergedTr?.segments as Array<{ start: number; end: number; text: string }>;
    expect(segs).toHaveLength(2);
    expect(segs[1]!.start).toBeGreaterThanOrEqual(1.0);
  });
});
