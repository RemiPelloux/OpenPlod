import { useEffect, useRef, useState } from 'react'
import { BookmarkPlus, Pencil, Play, Trash2 } from "@/components/icons"
import { Button } from './ui/button'
import { apiUrl, authenticatedHeaders } from '@/lib/runtime'
import { formatDuration } from '@/lib/utils'
import { BOOKMARKS_CHANGED, createBookmarkReadGuard, notifyBookmarksChanged, type RecordingBookmark } from '@/lib/bookmarks'
import { t } from '@/i18n'

export function RecordingBookmarks({ recordingId, currentTime, seek }: { recordingId: string; currentTime: number; seek: (seconds: number) => void }) {
  const [rows, setRows] = useState<RecordingBookmark[]>([]), [label, setLabel] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editDraft, setEditDraft] = useState('')
  const editCancelled = useRef(false)
  const renameTrigger = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    const abort = new AbortController()
    // The mutations below reach this guard through their change event.
    const reads = createBookmarkReadGuard()
    const load = () => {
      const isCurrent = reads.begin()
      fetch(apiUrl(`/recordings/${recordingId}/bookmarks`), { headers: authenticatedHeaders(), signal: abort.signal }).then(async response => {
        const data = await response.json(); if (!response.ok) throw new Error(data.error); if (isCurrent()) setRows(data.data)
      }).catch(e => { if (!abort.signal.aborted) setError(e.message) })
    }
    const onChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ recordingId?: string; rows?: RecordingBookmark[] }>).detail
      if (detail?.recordingId && detail.recordingId !== recordingId) return
      if (Array.isArray(detail?.rows)) { reads.invalidate(); setRows(detail.rows) }
      else load()
    }
    load()
    window.addEventListener(BOOKMARKS_CHANGED, onChanged)
    return () => { abort.abort(); window.removeEventListener(BOOKMARKS_CHANGED, onChanged) }
  }, [recordingId])

  const update = async (id?: string) => {
    setBusy(true); setError('')
    try {
      const response = await fetch(apiUrl(`/recordings/${recordingId}/bookmarks${id ? `/${id}` : ''}`), { method: id ? 'DELETE' : 'POST', headers: authenticatedHeaders({ 'Content-Type': 'application/json' }),
        body: id ? undefined : JSON.stringify({ id: crypto.randomUUID(), seconds: currentTime, label: label.trim() || t('Bookmark at {time}', { time: formatDuration(currentTime) }) }) })
      const data = await response.json(); if (!response.ok) throw new Error(data.error); setRows(data.data); setLabel('')
      notifyBookmarksChanged(recordingId, data.data)
    } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }

  // A rename started from the rename button ends with the focus back on that
  // button; the input it sat in is gone by then. Leaving the input by blur
  // clears the trigger, so focus stays where the user moved it.
  useEffect(() => {
    if (editingId !== null) return
    renameTrigger.current?.focus()
    renameTrigger.current = null
  }, [editingId])

  const startEdit = (row: RecordingBookmark, trigger: HTMLButtonElement | null = null) => {
    editCancelled.current = false
    renameTrigger.current = trigger
    setEditingId(row.id)
    setEditDraft(row.label)
  }

  const cancelEdit = () => {
    editCancelled.current = true
    setEditingId(null)
    setEditDraft('')
  }

  const commitEdit = async (row: RecordingBookmark) => {
    if (editCancelled.current) { editCancelled.current = false; return }
    const next = editDraft.trim()
    setEditingId(null)
    if (!next || next === row.label) return
    setBusy(true); setError('')
    try {
      const response = await fetch(apiUrl(`/recordings/${recordingId}/bookmarks/${row.id}`), {
        method: 'PATCH',
        headers: authenticatedHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ label: next }),
      })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error)
      setRows(data.data)
      notifyBookmarksChanged(recordingId, data.data)
    } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }

  return <section><div className="inspector-heading"><span>{t('Bookmarks')}</span><BookmarkPlus /></div>
    <div className="flex gap-2"><input className="min-w-0 w-full border rounded p-2 text-xs" aria-label={t('Bookmark label')} placeholder={t('At {time}', { time: formatDuration(currentTime) })} maxLength={160} value={label} onChange={e => setLabel(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void update() } }} /><Button size="icon" variant="outline" title={t('Bookmark current time')} aria-label={t('Bookmark current time')} disabled={busy} onClick={() => void update()}><BookmarkPlus /></Button></div>
    {rows.map(row => {
      const isPlaud = row.source === 'plaud' || /^Plaud Highlight #\d+$/.test(row.label)
      const isEditing = editingId === row.id
      return <div key={row.id} className="bookmark-row flex gap-2 items-center py-2">
        <button type="button" className={`bookmark-play-btn${isPlaud ? ' is-plaud' : ''}`} title={t('Play from {time}', { time: formatDuration(row.seconds) })} aria-label={t('Play from {time}', { time: formatDuration(row.seconds) })} onClick={() => seek(row.seconds)}>
          <Play className="size-3" />
        </button>
        <div className="min-w-0 flex-1">
          {isEditing ? (
            <input
              className="bookmark-rename-input min-w-0 w-full border rounded px-1.5 py-0.5 text-xs"
              autoFocus
              maxLength={160}
              aria-label={t('Rename bookmark')}
              value={editDraft}
              onFocus={e => e.currentTarget.select()}
              onChange={e => setEditDraft(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') { e.preventDefault(); void commitEdit(row) }
                else if (e.key === 'Escape') { e.preventDefault(); cancelEdit() }
              }}
              onBlur={() => { renameTrigger.current = null; void commitEdit(row) }}
            />
          ) : (
            <button
              type="button"
              className="bookmark-jump block w-full text-left min-w-0"
              title={t('Double-click to rename')}
              onClick={() => seek(row.seconds)}
              onDoubleClick={e => { e.preventDefault(); e.stopPropagation(); startEdit(row) }}
            >
              <span className="bookmark-heading block truncate">{row.label}</span>
            </button>
          )}
          <span className="bookmark-meta">{formatDuration(row.seconds)}{isPlaud ? ' · Plaud' : ''}</span>
        </div>
        <Button size="icon" variant="ghost" title={t('Rename bookmark')} aria-label={t('Rename bookmark')} disabled={isEditing} onClick={e => startEdit(row, e.currentTarget)}><Pencil className="size-3" /></Button>
        <Button size="icon" variant="ghost" title={t('Delete bookmark')} aria-label={t('Delete bookmark {label}', { label: row.label })} disabled={busy} onClick={() => void update(row.id)}><Trash2 className="size-3" /></Button>
      </div>
    })}
    {error && <p role="alert" className="device-error">{error}</p>}
  </section>
}
