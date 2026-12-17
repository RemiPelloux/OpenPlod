export type RecordingBookmark = {
  id: string;
  seconds: number;
  label: string;
  source?: 'manual' | 'plaud';
};

export const BOOKMARKS_CHANGED = 'openplod:bookmarks-changed';

export function notifyBookmarksChanged(recordingId: string, rows?: RecordingBookmark[]) {
  window.dispatchEvent(new CustomEvent(BOOKMARKS_CHANGED, { detail: { recordingId, rows } }));
}
