import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import type { Database } from 'bun:sqlite';
import type { RecordingBookmarks } from '../library/bookmarks';

export interface TranscriptSegmentLike {
  start?: number;
  end?: number;
  startTime?: number;
  endTime?: number;
  text?: string;
}

const OGG_CAPTURE = Buffer.from('OggS', 'ascii');
const PLAUD_STREAM_MAGIC = Buffer.from('PLAUD.AI', 'ascii');
const PTAG_MAGIC = Buffer.from('PTAG', 'ascii');
const FALLBACK_LABEL_RE = /^Plaud Highlight #\d+$/;
const LEGACY_PLAUD_PREFIX_RE = /^Plaud · /;
const MAX_HEADING_LENGTH = 58;
const ENRICHED_HEADING_VERSION = 2;
const LEADING_FILLER_RE =
  /^(?:ähm?|hm+|mhm|also|okay|ok|gut|ja+|genau|naja|und zwar|sozusagen|quasi|halt|eben|so|well|um+|uh+|right|yeah|like|alors|bon|oui|euh|donc)[,.:;!\s-]+/i;

/**
 * Extracts hardware highlight/chapter timestamps (in seconds) from a Plaud `.ogg`
 * recording buffer. Plaud devices multiplex a secondary `PLAUD.AI` Ogg logical
 * stream alongside Opus audio; each button press emits a `PTAG` packet carrying
 * a 32-bit little-endian millisecond timestamp at byte offset 6.
 */
export function extractPlaudOggMarkersFromBuffer(buffer: Buffer): number[] {
  const markers: number[] = [];
  let markerSerial: number | null = null;
  let offset = 0;

  while (offset + 27 <= buffer.length) {
    if (
      buffer[offset] !== OGG_CAPTURE[0] ||
      buffer[offset + 1] !== OGG_CAPTURE[1] ||
      buffer[offset + 2] !== OGG_CAPTURE[2] ||
      buffer[offset + 3] !== OGG_CAPTURE[3]
    ) {
      const next = buffer.indexOf(OGG_CAPTURE, offset + 1);
      if (next === -1) break;
      offset = next;
      continue;
    }

    const serial = buffer.readUInt32LE(offset + 14);
    const segmentCount = buffer[offset + 26];
    const tableEnd = offset + 27 + segmentCount;
    if (tableEnd > buffer.length) break;

    let bodyLength = 0;
    for (let i = 0; i < segmentCount; i++) {
      bodyLength += buffer[offset + 27 + i];
    }

    const bodyStart = tableEnd;
    const bodyEnd = bodyStart + bodyLength;
    if (bodyEnd > buffer.length) break;

    if (
      markerSerial === null &&
      bodyLength >= PLAUD_STREAM_MAGIC.length &&
      buffer.subarray(bodyStart, bodyStart + PLAUD_STREAM_MAGIC.length).equals(PLAUD_STREAM_MAGIC)
    ) {
      markerSerial = serial;
    } else if (
      markerSerial !== null &&
      serial === markerSerial &&
      bodyLength >= 10 &&
      buffer.subarray(bodyStart, bodyStart + PTAG_MAGIC.length).equals(PTAG_MAGIC)
    ) {
      const ms = buffer.readUInt32LE(bodyStart + 6);
      const seconds = Math.round((ms / 1000) * 10) / 10;
      if (Number.isFinite(seconds) && seconds >= 0 && seconds <= 86400) {
        markers.push(seconds);
      }
    }

    offset = bodyEnd;
  }

  markers.sort((a, b) => a - b);
  const deduplicated: number[] = [];
  for (const seconds of markers) {
    if (deduplicated.length === 0 || seconds - deduplicated[deduplicated.length - 1] > 1.5) {
      deduplicated.push(seconds);
    }
  }
  return deduplicated;
}

export function extractPlaudOggMarkers(filePath: string): number[] {
  if (!existsSync(filePath)) return [];
  const buffer = readFileSync(filePath);
  return extractPlaudOggMarkersFromBuffer(buffer);
}

/**
 * Builds a concise likely chapter description for a marker timestamp from
 * nearby transcript segments, falling back to `Plaud Highlight #<n>` when no
 * transcript is available yet.
 */
export function describeMarkerFromTranscript(
  seconds: number,
  segments: TranscriptSegmentLike[],
  index: number,
): string {
  const normalized = segments
    .map((segment) => ({
      start: typeof segment.start === 'number' ? segment.start : typeof segment.startTime === 'number' ? segment.startTime : NaN,
      end: typeof segment.end === 'number' ? segment.end : typeof segment.endTime === 'number' ? segment.endTime : NaN,
      text: (segment.text ?? '').replace(/\s+/g, ' ').trim(),
    }))
    .filter((segment) => Number.isFinite(segment.start) && segment.text.length > 0);

  if (normalized.length === 0) {
    return `Plaud Highlight #${index + 1}`;
  }

  // Prefer segments starting around or shortly after the button press, then widen slightly before it.
  const windowStart = Math.max(0, seconds - 5);
  const windowEnd = seconds + 25;
  const nearby = normalized.filter((segment) => {
    const segEnd = Number.isFinite(segment.end) ? segment.end : segment.start + 5;
    return segEnd >= windowStart && segment.start <= windowEnd;
  });

  if (nearby.length === 0) {
    return `Plaud Highlight #${index + 1}`;
  }

  const fromPress = nearby.filter((segment) => segment.start >= seconds - 3);
  const chosen = fromPress.length > 0 ? fromPress : nearby;
  let combined = chosen.map((segment) => segment.text).join(' ').replace(/\s+/g, ' ').trim();
  if (!combined) {
    return `Plaud Highlight #${index + 1}`;
  }

  // Strip spoken filler openers so the result reads like a crisp chapter heading.
  for (let i = 0; i < 3; i++) {
    const stripped = combined.replace(LEADING_FILLER_RE, '').trim();
    if (stripped === combined || stripped.length < 8) break;
    combined = stripped;
  }

  // Capitalize first letter cleanly.
  combined = combined.charAt(0).toUpperCase() + combined.slice(1);

  // Stop at the first natural sentence/clause boundary if it yields a compact heading.
  const firstClause = combined.match(/^([^.!?;\n]{12,58})(?:[.!?;\n]|(?:\s+[–—-]\s+))/);
  if (firstClause) {
    return firstClause[1].replace(/[,;:\s]+$/, '').trim();
  }

  if (combined.length <= MAX_HEADING_LENGTH) {
    return combined.replace(/[.!?,;:\s]+$/, '').trim();
  }

  const slice = combined.slice(0, MAX_HEADING_LENGTH);
  const lastSpace = slice.lastIndexOf(' ');
  const cut = lastSpace >= 20 ? slice.slice(0, lastSpace) : slice;
  return `${cut.replace(/[,;:.!?\-–—]+$/, '').trim()}…`;
}

function findOggSourcePath(filePath: string, recordingId: string): string | null {
  if (extname(filePath).toLowerCase() === '.ogg' && existsSync(filePath)) {
    return filePath;
  }
  const originalsDir = join(dirname(filePath), 'originals', recordingId);
  if (!existsSync(originalsDir)) return null;
  try {
    const match = readdirSync(originalsDir).find((entry) => extname(entry).toLowerCase() === '.ogg');
    return match ? join(originalsDir, match) : null;
  } catch {
    return null;
  }
}

function loadTranscriptSegments(database: Database, recordingId: string): TranscriptSegmentLike[] {
  const row = database
    .query('SELECT segments FROM transcripts WHERE recording_id = ? ORDER BY created_at DESC LIMIT 1')
    .get(recordingId) as { segments: string | null } | null;
  if (!row?.segments) return [];
  try {
    const parsed = JSON.parse(row.segments);
    return Array.isArray(parsed) ? (parsed as TranscriptSegmentLike[]) : [];
  } catch {
    return [];
  }
}

function ensureScanTable(database: Database) {
  database.exec(`CREATE TABLE IF NOT EXISTS plaud_marker_scans(
    recording_id TEXT PRIMARY KEY REFERENCES recordings(id) ON DELETE CASCADE,
    scanned_at TEXT NOT NULL,
    enriched INTEGER NOT NULL DEFAULT 0
  )`);
}

/**
 * Lazily and idempotently detects Plaud hardware markers (`PTAG`) in the
 * recording's `.ogg` source file and persists them as recording bookmarks.
 * If a recording was first opened before transcription finished, generic
 * `Plaud Highlight #N` labels are automatically upgraded once transcript
 * segments become available.
 */
export function syncPlaudHardwareMarkers(
  database: Database,
  bookmarkStore: RecordingBookmarks,
  recordingId: string,
): void {
  ensureScanTable(database);

  const recording = database
    .query("SELECT file_path AS filePath, duration_seconds AS duration FROM recordings WHERE id = ? AND retention_state = 'active'")
    .get(recordingId) as { filePath: string; duration: number | null } | null;
  if (!recording?.filePath) return;

  const scan = database
    .query('SELECT enriched FROM plaud_marker_scans WHERE recording_id = ?')
    .get(recordingId) as { enriched: number } | null;

  const segments = loadTranscriptSegments(database, recordingId);
  const hasSegments = segments.length > 0;

  if (scan) {
    if (scan.enriched >= ENRICHED_HEADING_VERSION || !hasSegments) return;
    // Upgrade fallback or legacy verbose `Plaud · …` labels to concise headings.
    const existing = bookmarkStore.list(recordingId) as Array<{ id: string; seconds: number; label: string; source?: string }>;
    let fallbackIndex = 0;
    for (const bookmark of existing) {
      const isUpgradeable =
        FALLBACK_LABEL_RE.test(bookmark.label) ||
        LEGACY_PLAUD_PREFIX_RE.test(bookmark.label);
      if (!isUpgradeable) continue;
      const heading = describeMarkerFromTranscript(bookmark.seconds, segments, fallbackIndex++);
      if (heading !== bookmark.label || bookmark.source !== 'plaud') {
        database
          .query("UPDATE recording_bookmarks SET label = ?, source = 'plaud' WHERE recording_id = ? AND id = ?")
          .run(heading, recordingId, bookmark.id);
      }
    }
    database
      .query('UPDATE plaud_marker_scans SET enriched = ?, scanned_at = ? WHERE recording_id = ?')
      .run(ENRICHED_HEADING_VERSION, new Date().toISOString(), recordingId);
    return;
  }

  const oggPath = findOggSourcePath(recording.filePath, recordingId);
  const markers = oggPath ? extractPlaudOggMarkers(oggPath) : [];

  if (markers.length > 0) {
    const existing = bookmarkStore.list(recordingId) as Array<{ id: string; seconds: number; label: string }>;
    for (let i = 0; i < markers.length; i++) {
      const seconds = markers[i];
      if (recording.duration && seconds > recording.duration) continue;
      const alreadyPresent = existing.some((item) => Math.abs(item.seconds - seconds) <= 2.5);
      if (alreadyPresent) continue;
      const label = describeMarkerFromTranscript(seconds, segments, i);
      bookmarkStore.add(recordingId, {
        id: crypto.randomUUID(),
        seconds,
        label,
        source: 'plaud',
      });
    }
  }

  database
    .query('INSERT OR REPLACE INTO plaud_marker_scans(recording_id, scanned_at, enriched) VALUES(?, ?, ?)')
    .run(recordingId, new Date().toISOString(), hasSegments || markers.length === 0 ? ENRICHED_HEADING_VERSION : 0);
}
