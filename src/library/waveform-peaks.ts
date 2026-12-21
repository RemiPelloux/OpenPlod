import { existsSync, statSync } from 'node:fs';
import type { Database } from 'bun:sqlite';

export interface WaveformPeaks {
  peaks: number[];
  duration: number;
}

const DEFAULT_BAR_COUNT = 240;
const SAMPLE_RATE = 800; // 800 Hz mono s16le = 1.6 KB/s, fast even for 5-hour files
// Bars are cut from these at the end, so a bar edge is off by a quarter of a bar at most.
const FINE_BUCKETS_PER_BAR = 8;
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
 * Collects peak maxima from signed 16-bit PCM whose length is only known when
 * the stream ends. Bars have to follow the decoded audio: the stored
 * `duration_seconds` is the end of the last speech segment and can be much
 * shorter than the file, which would shift every bar and pile the rest of the
 * audio into the last one. Samples go into fine buckets of equal size; when
 * these run out, neighbours are merged and the bucket size doubles, so memory
 * stays constant for recordings of any length.
 */
export function createPeakAccumulator(barCount = DEFAULT_BAR_COUNT) {
  const capacity = Math.max(1, barCount) * FINE_BUCKETS_PER_BAR;
  const fine = new Float32Array(capacity);
  let samplesPerBucket = 1;
  let bucket = 0;
  let samplesInBucket = 0;
  let totalSamples = 0;
  let carryByte: number | null = null;

  const add = (sample: number) => {
    if (samplesInBucket === samplesPerBucket) {
      bucket++;
      samplesInBucket = 0;
      if (bucket === capacity) {
        for (let i = 0; i < capacity / 2; i++) fine[i] = Math.max(fine[2 * i], fine[2 * i + 1]);
        fine.fill(0, capacity / 2);
        samplesPerBucket *= 2;
        bucket = capacity / 2;
      }
    }
    const abs = Math.abs(sample);
    if (abs > fine[bucket]) fine[bucket] = abs;
    samplesInBucket++;
    totalSamples++;
  };

  return {
    /** Adds a chunk of little-endian PCM; a sample may be split across two chunks. */
    push(chunk: Uint8Array) {
      if (chunk.byteLength === 0) return;
      let offset = 0;
      if (carryByte !== null) {
        add(((chunk[0] << 8) | carryByte) << 16 >> 16);
        carryByte = null;
        offset = 1;
      }
      const usableEnd = chunk.byteLength - ((chunk.byteLength - offset) % 2);
      for (let i = offset; i < usableEnd; i += 2) {
        add(((chunk[i + 1] << 8) | chunk[i]) << 16 >> 16);
      }
      if (usableEnd < chunk.byteLength) {
        carryByte = chunk[chunk.byteLength - 1];
      }
    },
    /** Normalized peaks in `[0, 1]`, one bar per equal share of the samples seen. */
    finish(): { peaks: number[]; totalSamples: number } {
      if (totalSamples === 0 || barCount <= 0) return { peaks: [], totalSamples };

      const count = Math.min(barCount, totalSamples);
      const raw = new Float32Array(count);
      let maxPeak = 0;
      for (let i = 0; i < count; i++) {
        const start = Math.floor((i * totalSamples) / count);
        const end = Math.max(start + 1, Math.floor(((i + 1) * totalSamples) / count));
        const lastBucket = Math.floor((end - 1) / samplesPerBucket);
        let barMax = 0;
        for (let b = Math.floor(start / samplesPerBucket); b <= lastBucket; b++) {
          if (fine[b] > barMax) barMax = fine[b];
        }
        raw[i] = barMax;
        if (barMax > maxPeak) maxPeak = barMax;
      }

      const scale = maxPeak > 0 ? maxPeak : 1;
      return { peaks: Array.from(raw, (value) => Math.round((value / scale) * 1000) / 1000), totalSamples };
    },
  };
}

/**
 * Downsamples an array of signed 16-bit PCM samples into `barCount` normalized
 * peak values in `[0, 1]`.
 */
export function computePeaksFromPcm16(pcm: Uint8Array, barCount = DEFAULT_BAR_COUNT): number[] {
  const accumulator = createPeakAccumulator(barCount);
  accumulator.push(pcm);
  return accumulator.finish().peaks;
}

async function extractPeaksWithFfmpeg(
  filePath: string,
  barCount = DEFAULT_BAR_COUNT,
): Promise<WaveformPeaks | null> {
  const ffmpeg = resolveFfmpeg();
  if (!ffmpeg || !existsSync(filePath)) return null;

  const proc = Bun.spawn(
    [ffmpeg, '-hide_banner', '-loglevel', 'error', '-i', filePath, '-vn', '-ac', '1', '-ar', String(SAMPLE_RATE), '-f', 's16le', 'pipe:1'],
    { stdout: 'pipe', stderr: 'ignore' },
  );

  // Stream into the accumulator to keep memory tiny even for multi-hour recordings.
  const accumulator = createPeakAccumulator(barCount);
  const reader = proc.stdout.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) accumulator.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const exitCode = await proc.exited;
  const { peaks, totalSamples } = accumulator.finish();
  if (exitCode !== 0 || totalSamples === 0) return null;

  return { peaks, duration: Math.round((totalSamples / SAMPLE_RATE) * 10) / 10 };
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
    .query("SELECT file_path AS filePath FROM recordings WHERE id = ? AND retention_state = 'active'")
    .get(recordingId) as { filePath: string } | null;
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
    const computed = await extractPeaksWithFfmpeg(recording.filePath);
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
