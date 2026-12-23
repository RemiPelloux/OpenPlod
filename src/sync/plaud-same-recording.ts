/**
 * One Plaud recording can reach the vault over Bluetooth (`serial:sessionId`) or from the cloud (`f_…`).
 * The session ID is the start time in seconds, so the start time links both copies.
 */
const TOLERANCE_MS = 2000;
/** Session IDs below this (2001) are not usable as a start time. */
const EARLIEST_SESSION = 1_000_000_000;

export interface SavedPlaudRecording { id: string; sourceId: string | null; transport: string | null; recordedAt: string | null }

export const sessionStart = (sessionId: number): string | null =>
  sessionId >= EARLIEST_SESSION ? new Date(sessionId * 1000).toISOString() : null;

/** The cloud copy of a recording that is still on the device. */
export function findCloudCopy<T extends SavedPlaudRecording>(rows: T[], sessionId: number): T | undefined {
  if (sessionId < EARLIEST_SESSION) return undefined;
  return rows.find(row => row.transport === 'cloud' && row.recordedAt !== null
    && Math.abs(Date.parse(row.recordedAt) - sessionId * 1000) <= TOLERANCE_MS);
}

/** The Bluetooth copy of a recording listed in the cloud. */
export function findDeviceCopy<T extends SavedPlaudRecording>(rows: T[], recording: { serial: string | null; startTimeMs: number }): T | undefined {
  if (!recording.serial || !(recording.startTimeMs > 0)) return undefined;
  const prefix = `${recording.serial}:`;
  return rows.find(row => row.sourceId?.startsWith(prefix)
    && Math.abs(Number(row.sourceId.slice(prefix.length)) * 1000 - recording.startTimeMs) <= TOLERANCE_MS);
}
