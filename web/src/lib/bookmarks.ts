export type RecordingBookmark = {
  id: string;
  seconds: number;
  label: string;
  source?: 'manual' | 'plaud';
};

export const BOOKMARKS_CHANGED = 'openplod:bookmarks-changed';

/**
 * Tells a bookmark GET whether its answer is still the newest state known.
 *
 * A GET that started before a mutation or a `BOOKMARKS_CHANGED` event can
 * answer after it. Applying that answer would put an older snapshot over the
 * newer rows until the next update or remount.
 */
export function createBookmarkReadGuard() {
  let version = 0;
  return {
    /** Call when a GET starts. The returned check is true while its answer may be applied. */
    begin() {
      const started = ++version;
      return () => started === version;
    },
    /** Call when newer rows arrived some other way. */
    invalidate() {
      version++;
    },
  };
}

export function notifyBookmarksChanged(recordingId: string, rows?: RecordingBookmark[]) {
  window.dispatchEvent(new CustomEvent(BOOKMARKS_CHANGED, { detail: { recordingId, rows } }));
}
