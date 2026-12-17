import { existsSync } from 'node:fs';
import { mkdir, stat, unlink } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { inArray, eq } from 'drizzle-orm';
import { db } from '../db/client';
import { recordings, transcripts } from '../db/schema';
import { durableCopy, durableWrite, ensureDiskSpace, formatBytes, fsyncDirectory, sha256File } from './durable-files';
import { importRecordingFile, incomingDirectory, safeFilename, softDeleteRecording } from './recording-library';

const execFileAsync = promisify(execFile);

export type MergeRecordingsInput = {
  recordingIds: string[];
  title?: string;
};

export type MergeRecordingsResult = {
  recording: typeof recordings.$inferSelect;
  backupDirectory: string;
  mergedCount: number;
  sourceIds: string[];
};

function formatDurationLabel(seconds: number | null | undefined): string {
  const total = Math.max(0, Math.round(seconds || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${m}:${String(s).padStart(2, '0')}`;
}

function chronologicalKey(row: typeof recordings.$inferSelect): number {
  const parsed = Date.parse(row.recordedAt || row.uploadedAt || '');
  return Number.isFinite(parsed) ? parsed : 0;
}

function defaultMergedTitle(sources: Array<typeof recordings.$inferSelect>): string {
  const first = (sources[0]?.originalFilename || 'Merged recording').replace(/\.[^.]+$/, '');
  const cleaned = first.replace(/[\s_-]*(teil|part|pt\.?)\s*\d+$/i, '').trim();
  return `${cleaned || first} (merged)`;
}

function mergeBackupsRoot(): string {
  return resolve(dirname(resolve(process.env.OPENPLOD_LIBRARY_PATH || './data/recordings')), 'merge-backups');
}

async function probeDurationSeconds(filePath: string): Promise<number | null> {
  try {
    const { stdout } = await execFileAsync('ffprobe', [
      '-v', 'error',
      '-show_entries', 'format=duration',
      '-of', 'default=noprint_wrappers=1:nokey=1',
      filePath,
    ], { timeout: 15000 });
    const value = Number(stdout.trim());
    return Number.isFinite(value) && value >= 0 ? value : null;
  } catch {
    return null;
  }
}

async function concatAudioFiles(sourcePaths: string[], outputPath: string): Promise<void> {
  const args: string[] = ['-hide_banner', '-loglevel', 'error', '-y'];
  for (const path of sourcePaths) {
    args.push('-i', path);
  }
  const filterParts = sourcePaths.map(
    (_, index) => `[${index}:a:0]aresample=48000,aformat=channel_layouts=mono[a${index}]`,
  );
  const concatInputs = sourcePaths.map((_, index) => `[a${index}]`).join('');
  const filterComplex = `${filterParts.join(';')};${concatInputs}concat=n=${sourcePaths.length}:v=0:a=1[outa]`;
  args.push('-filter_complex', filterComplex, '-map', '[outa]', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', outputPath);
  await execFileAsync('ffmpeg', args, { timeout: 600000 });
}

type StoredSegment = {
  start: number;
  end: number;
  text: string;
  speaker?: number | string;
  confidence?: number | null;
};

/**
 * Merges 2+ active recordings in chronological order:
 * 1. Archives durable copies of all original audio files + manifest.json in `<vault>/merge-backups/`.
 * 2. Concatenates audio via ffmpeg into a new `.m4a` recording and imports it into the active library.
 * 3. Writes a detailed Markdown merge summary (timestamp, source parts, metadata, backup path) into the new recording's notes.
 * 4. Concatenates existing transcripts & time-shifted segments when available.
 * 5. Moves the original source recordings out of the active list into Trash.
 */
export async function mergeRecordings(input: MergeRecordingsInput): Promise<MergeRecordingsResult> {
  const uniqueIds = [...new Set(input.recordingIds.map(id => id.trim()).filter(Boolean))];
  if (uniqueIds.length < 2) throw new Error('Select at least two recordings to merge.');
  if (uniqueIds.length > 20) throw new Error('You can merge up to 20 recordings at once.');

  const rows = await db.select().from(recordings).where(inArray(recordings.id, uniqueIds));
  if (rows.length !== uniqueIds.length) throw new Error('One or more selected recordings were not found.');
  if (rows.some(row => row.retentionState !== 'active')) {
    throw new Error('Only active recordings can be merged.');
  }

  // Sort strictly chronologically (oldest first).
  const ordered = [...rows].sort((a, b) => chronologicalKey(a) - chronologicalKey(b) || a.id.localeCompare(b.id));
  for (const row of ordered) {
    if (!existsSync(row.filePath)) {
      throw new Error(`Audio file is missing for recording "${row.originalFilename || row.id}".`);
    }
  }

  // Check disk space for backups + merged output before writing anything.
  const sizes = await Promise.all(ordered.map(async row => (await stat(row.filePath)).size));
  const totalSourceBytes = sizes.reduce((sum, size) => sum + size, 0);
  const backupsRoot = mergeBackupsRoot();
  await mkdir(backupsRoot, { recursive: true, mode: 0o700 });
  await ensureDiskSpace(backupsRoot, totalSourceBytes * 2);

  // Measure per-file durations for accurate transcript offset shifting and metadata.
  const durations = await Promise.all(
    ordered.map(async row => (await probeDurationSeconds(row.filePath)) ?? row.durationSeconds ?? 0),
  );

  // Concatenate audio into a staging file inside incomingDirectory().
  const incomingDir = incomingDirectory();
  await mkdir(incomingDir, { recursive: true });
  const mergeToken = crypto.randomUUID();
  const desiredTitle = (input.title?.trim() || defaultMergedTitle(ordered)).slice(0, 180);
  const cleanDisplayBase = desiredTitle
    .replace(/[/\\<>:"|?*\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\.m4a$/i, '') || 'Merged recording';
  const mergedFilename = `${cleanDisplayBase}.m4a`;
  const stagedFilename = `${safeFilename(cleanDisplayBase)}.m4a`;
  const stagedOutput = resolve(incomingDir, `${mergeToken}-${stagedFilename}`);

  const mergedAt = new Date();
  const stamp = mergedAt.toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const backupDirectory = join(backupsRoot, `${stamp}_${mergeToken.slice(0, 8)}`);

  try {
    await concatAudioFiles(ordered.map(row => row.filePath), stagedOutput);
    const mergedStat = await stat(stagedOutput);
    const mergedDuration = Math.round((await probeDurationSeconds(stagedOutput)) ?? durations.reduce((a, b) => a + b, 0));

    // Archive durable copies of every original file + manifest.json before mutating the library.
    await mkdir(backupDirectory, { recursive: true, mode: 0o700 });
    const archivedParts: Array<{
      index: number;
      id: string;
      originalFilename: string;
      recordedAt: string | null;
      durationSeconds: number;
      fileSizeBytes: number;
      sourceProvider: string | null;
      sha256: string;
      backupFile: string;
    }> = [];

    for (let i = 0; i < ordered.length; i++) {
      const row = ordered[i]!;
      const ext = extname(row.filePath) || extname(row.originalFilename || '') || '.m4a';
      const base = safeFilename((row.originalFilename || basename(row.filePath)).replace(/\.[^.]+$/, ''));
      const backupFileName = `${String(i + 1).padStart(2, '0')}-${base}${ext}`;
      const backupPath = join(backupDirectory, backupFileName);
      await durableCopy(row.filePath, backupPath);
      const sha256 = row.fingerprint || await sha256File(backupPath);
      archivedParts.push({
        index: i + 1,
        id: row.id,
        originalFilename: row.originalFilename || basename(row.filePath),
        recordedAt: row.recordedAt,
        durationSeconds: Math.round(durations[i] || 0),
        fileSizeBytes: sizes[i] || 0,
        sourceProvider: row.sourceProvider,
        sha256,
        backupFile: backupFileName,
      });
    }

    // Build structured Markdown merge note with provenance & metadata.
    const mergedTags = [...new Set(ordered.flatMap(row => Array.isArray(row.tags) ? row.tags : []))];
    const partLines = archivedParts.map(part => {
      const when = part.recordedAt ? new Date(part.recordedAt).toISOString().replace('T', ' ').slice(0, 19) + ' UTC' : 'unknown date';
      return `${part.index}. **${part.originalFilename}** — ${when} · ${formatDurationLabel(part.durationSeconds)} · ${formatBytes(part.fileSizeBytes)} · Source: \`${part.sourceProvider || 'upload'}\` · ID: \`${part.id}\``;
    });
    const existingNotes = ordered
      .map((row, idx) => row.notes?.trim() ? `### Part ${idx + 1}: ${row.originalFilename || row.id}\n${row.notes.trim()}` : '')
      .filter(Boolean);

    const mergeNote = [
      `## Merge Summary`,
      `- **Created:** ${mergedAt.toISOString().replace('T', ' ').slice(0, 19)} UTC`,
      `- **Merged file:** \`${mergedFilename}\``,
      `- **Total duration:** ${formatDurationLabel(mergedDuration)} (${formatBytes(mergedStat.size)})`,
      `- **Combined parts:** ${ordered.length} (chronological order)`,
      `- **Original backups:** \`${backupDirectory}\``,
      ``,
      `### Source Recordings`,
      ...partLines,
      ...(existingNotes.length ? ['', '### Notes from Source Recordings', ...existingNotes] : []),
    ].join('\n');

    const { recording: imported } = await importRecordingFile({
      sourcePath: stagedOutput,
      provenance: {
        sourceProvider: 'upload',
        sourceTransport: 'upload',
        recordedAt: ordered[0]!.recordedAt || mergedAt.toISOString(),
      },
      originalFilename: mergedFilename,
      metadata: {
        recordingType: ordered[0]!.recordingType || 'other',
        tags: mergedTags,
        notes: mergeNote,
        durationMs: mergedDuration * 1000,
      },
    });

    await durableWrite(
      join(backupDirectory, 'manifest.json'),
      JSON.stringify({
        mergedRecordingId: imported.id,
        mergedFilename,
        mergedAt: mergedAt.toISOString(),
        mergedDurationSeconds: mergedDuration,
        mergedFileSizeBytes: mergedStat.size,
        mergedSha256: imported.fingerprint,
        parts: archivedParts,
      }, null, 2) + '\n',
    );
    await fsyncDirectory(backupDirectory);

    // Combine existing transcripts (if any) with cumulative time offsets so transcribed parts stay searchable.
    const sourceTranscripts = await db.select().from(transcripts).where(inArray(transcripts.recordingId, ordered.map(r => r.id)));
    const byRecording = new Map(sourceTranscripts.map(tr => [tr.recordingId, tr]));
    if (byRecording.size > 0) {
      const mergedTextParts: string[] = [];
      const mergedSegments: StoredSegment[] = [];
      let offset = 0;
      for (let i = 0; i < ordered.length; i++) {
        const row = ordered[i]!;
        const tr = byRecording.get(row.id);
        if (tr?.fullText?.trim()) {
          mergedTextParts.push(tr.fullText.trim());
        }
        if (Array.isArray(tr?.segments)) {
          for (const seg of tr.segments as StoredSegment[]) {
            mergedSegments.push({
              ...seg,
              start: Number((seg.start + offset).toFixed(3)),
              end: Number((seg.end + offset).toFixed(3)),
            });
          }
        }
        offset += durations[i] || 0;
      }
      const combinedText = mergedTextParts.join('\n\n');
      if (combinedText) {
        await db.insert(transcripts).values({
          recordingId: imported.id,
          fullText: combinedText,
          origin: 'generated',
          segments: mergedSegments,
          wordCount: combinedText.split(/\s+/).filter(Boolean).length,
        });
        if (byRecording.size === ordered.length) {
          await db.update(recordings)
            .set({ status: 'complete', processedAt: mergedAt.toISOString() })
            .where(eq(recordings.id, imported.id));
        }
      }
    }

    // Move originals out of the active list into Trash (copies are also safely in merge-backups/).
    for (const row of ordered) {
      await softDeleteRecording(row.id);
    }

    const [fresh] = await db.select().from(recordings).where(eq(recordings.id, imported.id)).limit(1);
    return {
      recording: fresh!,
      backupDirectory,
      mergedCount: ordered.length,
      sourceIds: ordered.map(row => row.id),
    };
  } finally {
    await unlink(stagedOutput).catch(() => undefined);
  }
}
