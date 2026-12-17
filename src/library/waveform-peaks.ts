import { existsSync, statSync } from 'node:fs';
import type { Database } from 'bun:sqlite';

export interface WaveformPeaks {
  peaks: number[];
  duration: number;
}

const DEFAULT_BAR_COUNT = 240;
const SAMPLE_RATE = 800; // 800 Hz mono s16le = 1.6 KB/s, fast even for 5-hour files
const inFlight = new Map<string, Promise<WaveformPeaks | null>>();

function resolveFfmpeg(): string | null {
  const fromPath = Bun.which('ffmpeg');
  if (fromPath) return fromPath;
  for (const candidate of ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg']) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function ensurePeaksTable(database: Database) {
  database.exec(`CREATE TABLE IF NOT EXISTS recording_waveform_peaks(
    recording_id TEXT PRIMARY KEY REFERENCES recordings(id) ON DELETE CASCADE,
    file_mtime_ms REAL NOT NULL,
    peaks TEXT NOT NULL,
    duration REAL NOT NULL,
    computed_at TEXT NOT NULL
  )`);
}

/**
 * Downsamples an array of signed 16-bit PCM samples into `barCount` normalized
 * peak values in `[0, 1]`.
 */
export function computePeaksFromPcm16(pcm: Uint8Array, barCount = DEFAULT_BAR_COUNT): number[] {
  const totalSamples = Math.floor(pcm.byteLength / 2);
  if (totalSamples === 0 || barCount <= 0) return [];

  const view = new DataView(pcm.buffer, pcm.byteOffset, totalSamples * 2);
  const count = Math.min(barCount, totalSamples);
  const raw = new Float32Array(count);
  let maxPeak = 0;

  for (let i = 0; i < count; i++) {
    const start = Math.floor((i * totalSamples) / count);
    const end = Math.max(start + 1, Math.floor(((i + 1) * totalSamples) / count));
    let bucketMax = 0;
    for (let s = start; s < end; s++) {
      const sample = Math.abs(view.getInt16(s * 2, true));
      if (sample > bucketMax) bucketMax = sample;
    }
    raw[i] = bucketMax;
    if (bucketMax > maxPeak) maxPeak = bucketMax;
  }

  const scale = maxPeak > 0 ? maxPeak : 1;
  return Array.from(raw, (value) => Math.round((value / scale) * 1000) / 1000);
}

async function extractPeaksWithFfmpeg(
  filePath: string,
  knownDuration: number | null,
  barCount = DEFAULT_BAR_COUNT,
): Promise<WaveformPeaks | null> {
  const ffmpeg = resolveFfmpeg();
  if (!ffmpeg || !existsSync(filePath)) return null;

  const proc = Bun.spawn(
    [ffmpeg, '-hide_banner', '-loglevel', 'error', '-i', filePath, '-vn', '-ac', '1', '-ar', String(SAMPLE_RATE), '-f', 's16le', 'pipe:1'],
    { stdout: 'pipe', stderr: 'ignore' },
  );

  // Stream into fixed buckets when duration is known to keep memory tiny even for multi-hour recordings.
  if (knownDuration && knownDuration > 0) {
    const expectedSamples = Math.max(barCount, Math.ceil(knownDuration * SAMPLE_RATE));
    const bucketMax = new Float32Array(barCount);
    let sampleIndex = 0;
    let carryByte: number | null = null;
    const reader = proc.stdout.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;

        let offset = 0;
        if (carryByte !== null) {
          const sample = ((value[0] << 8) | carryByte) << 16 >> 16;
          const abs = Math.abs(sample);
          const bucket = Math.min(barCount - 1, Math.floor((sampleIndex * barCount) / expectedSamples));
          if (abs > bucketMax[bucket]) bucketMax[bucket] = abs;
          sampleIndex++;
          carryByte = null;
          offset = 1;
        }

        const usableEnd = value.byteLength - ((value.byteLength - offset) % 2);
        for (let i = offset; i < usableEnd; i += 2) {
          const sample = ((value[i + 1] << 8) | value[i]) << 16 >> 16;
          const abs = Math.abs(sample);
          const bucket = Math.min(barCount - 1, Math.floor((sampleIndex * barCount) / expectedSamples));
          if (abs > bucketMax[bucket]) bucketMax[bucket] = abs;
          sampleIndex++;
        }

        if (usableEnd < value.byteLength) {
          carryByte = value[value.byteLength - 1];
        }
      }
    } finally {
      reader.releaseLock();
    }

    const exitCode = await proc.exited;
    if (exitCode !== 0 || sampleIndex === 0) return null;

    let maxPeak = 0;
    for (let i = 0; i < barCount; i++) {
      if (bucketMax[i] > maxPeak) maxPeak = bucketMax[i];
    }
    const scale = maxPeak > 0 ? maxPeak : 1;
    const peaks = Array.from(bucketMax, (v) => Math.round((v / scale) * 1000) / 1000);
    const actualDuration = Math.round((sampleIndex / SAMPLE_RATE) * 10) / 10;
    return { peaks, duration: actualDuration > 0 ? actualDuration : knownDuration };
  }

  const rawBuffer = new Uint8Array(await new Response(proc.stdout).arrayBuffer());
  const exitCode = await proc.exited;
  if (exitCode !== 0 || rawBuffer.byteLength < 2) return null;

  const peaks = computePeaksFromPcm16(rawBuffer, barCount);
  const duration = Math.round((Math.floor(rawBuffer.byteLength / 2) / SAMPLE_RATE) * 10) / 10;
  return { peaks, duration };
}

/**
 * Returns cached waveform peaks for an active recording, computing them once via
 * FFmpeg at low sample rate and persisting them in SQLite for instant subsequent loads.
 */
export async function getOrComputeWaveformPeaks(
  database: Database,
  recordingId: string,
): Promise<WaveformPeaks | null> {
  ensurePeaksTable(database);

  const recording = database
    .query("SELECT file_path AS filePath, duration_seconds AS duration FROM recordings WHERE id = ? AND retention_state = 'active'")
    .get(recordingId) as { filePath: string; duration: number | null } | null;
  if (!recording?.filePath || !existsSync(recording.filePath)) return null;

  let mtimeMs = 0;
  try {
    mtimeMs = statSync(recording.filePath).mtimeMs;
  } catch {
    return null;
  }

  const cached = database
    .query('SELECT file_mtime_ms AS mtimeMs, peaks, duration FROM recording_waveform_peaks WHERE recording_id = ?')
    .get(recordingId) as { mtimeMs: number; peaks: string; duration: number } | null;

  if (cached && Math.abs(cached.mtimeMs - mtimeMs) < 1) {
    try {
      const parsed = JSON.parse(cached.peaks);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return { peaks: parsed as number[], duration: cached.duration };
      }
    } catch {
      // Recompute corrupted cache entry.
    }
  }

  const existing = inFlight.get(recordingId);
  if (existing) return existing;

  const task = (async () => {
    const computed = await extractPeaksWithFfmpeg(recording.filePath, recording.duration);
    if (!computed || computed.peaks.length === 0) return null;
    database
      .query(
        'INSERT OR REPLACE INTO recording_waveform_peaks(recording_id, file_mtime_ms, peaks, duration, computed_at) VALUES(?, ?, ?, ?, ?)',
      )
      .run(recordingId, mtimeMs, JSON.stringify(computed.peaks), computed.duration, new Date().toISOString());
    return computed;
  })().finally(() => {
    inFlight.delete(recordingId);
  });

  inFlight.set(recordingId, task);
  return task;
}
