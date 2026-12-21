/** Renames saved here that a list read started earlier does not carry yet. */
export type SavedRename = { title: string; revision: number }

type Renamable = { id: string; title: string; revision: number }

/**
 * Lay the saved renames over rows that arrived from the server.
 *
 * A list read that started before a rename was saved answers with the old
 * title and the old revision. Shown as is, it would undo the rename on screen
 * and make the next edit fail with a revision conflict. Such a row is brought
 * up to the saved state; a row at or past the saved revision is the server's
 * newer truth, wins, and settles the rename.
 */
export function applySavedRenames<T extends Renamable>(rows: T[], saved: Map<string, SavedRename>): T[] {
  if (saved.size === 0) return rows
  return rows.map(row => {
    const rename = saved.get(row.id)
    if (!rename) return row
    if (row.revision >= rename.revision) {
      saved.delete(row.id)
      return row
    }
    return { ...row, title: rename.title, revision: rename.revision }
  })
}
