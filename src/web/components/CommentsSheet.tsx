import { useCallback, useEffect, useRef, useState } from 'react'
import type { NoteDto, NotesPage, TrackDetail, TrackSummary } from '../../shared/dto'
import { formatGalleryDate } from '../../shared/time'
import { api, ApiError, uuid } from '../api'
import { refresh } from '../store'
import { getPlayer } from '../player'
import { Sheet } from './Sheet'
import { Icon } from './Glyph'

interface Props { t: TrackSummary; zone: string; onClose: () => void }
interface Pending { id: string; body: string; revisionId: string | null; failed: string | null }

const draftKey = (id: string) => `ag.draft.${id}`

export function CommentsSheet({ t, zone, onClose }: Props) {
  const [notes, setNotes] = useState<NoteDto[] | null>(null)
  const [revNames, setRevNames] = useState<Map<string, string>>(new Map())
  const [loadError, setLoadError] = useState<string | null>(null)
  const [draft, setDraft] = useState(() => sessionStorage.getItem(draftKey(t.id)) ?? '')
  const [pending, setPending] = useState<Pending | null>(null)
  const listRef = useRef<HTMLOListElement>(null)
  const seenCount = useRef(t.noteCount)

  const load = useCallback(async () => {
    try {
      const all: NoteDto[] = []
      let cursor: string | null = null
      do {
        const page: NotesPage = await api<NotesPage>(`/api/tracks/${t.id}/notes?limit=200${cursor ? `&after=${encodeURIComponent(cursor)}` : ''}`)
        all.push(...page.notes); cursor = page.next
      } while (cursor)
      setNotes(all); setLoadError(null)
      const d = await api<TrackDetail>(`/api/tracks/${t.id}`)
      setRevNames(new Map(d.revisions.map((r) => [r.id, r.sourceName])))
    } catch (e) { setLoadError((e as Error).message) }
  }, [t.id])

  useEffect(() => { void load() }, [load])
  // Another device commented: refresh the thread without touching the draft.
  useEffect(() => { if (t.noteCount !== seenCount.current) { seenCount.current = t.noteCount; void load() } }, [t.noteCount, load])
  useEffect(() => { listRef.current?.lastElementChild?.scrollIntoView({ block: 'end' }) }, [notes, pending])
  useEffect(() => { if (draft) sessionStorage.setItem(draftKey(t.id), draft); else sessionStorage.removeItem(draftKey(t.id)) }, [draft, t.id])

  async function send(p: Pending) {
    setPending({ ...p, failed: null })
    try {
      const note = await api<NoteDto>(`/api/tracks/${t.id}/notes`, { json: { id: p.id, body: p.body, revisionId: p.revisionId } })
      setNotes((n) => [...(n ?? []).filter((x) => x.id !== note.id), note])
      setPending(null)
      void refresh()
    } catch (e) {
      // Keep the unsent text; never pretend it is saved.
      setPending({ ...p, failed: e instanceof ApiError ? e.message : 'Not saved: the gallery could not be reached.' })
    }
  }

  function post() {
    const body = draft.trim()
    if (!body || (pending && !pending.failed)) return
    const player = getPlayer()
    const heard = player.trackId === t.id ? player.revisionId : t.currentRev
    setDraft('')
    void send({ id: uuid(), body: draft, revisionId: heard, failed: null })
  }

  return (
    <Sheet label={`Comments on ${t.title}`} onClose={onClose} className="comments">
      <header className="sheet-head">
        <h2><span className="visually-hidden">Comments on </span>{t.title}</h2>
        <button type="button" className="icon-btn" aria-label="Close comments" onClick={onClose}><Icon name="close" /></button>
      </header>
      <div className="thread" aria-live="off">
        {loadError && <p className="notice">Comments could not be loaded. {loadError} <button type="button" className="link" onClick={() => void load()}>Retry</button></p>}
        {notes && notes.length === 0 && !pending && <p className="empty-thread">No comments yet. Write down what you hear.</p>}
        <ol ref={listRef} className="notes">
          {notes?.map((n) => (
            <li key={n.id} className="note">
              <p className="note-body">{n.body}</p>
              <p className="note-meta">
                <time dateTime={new Date(n.createdMs).toISOString()}>{formatGalleryDate(n.createdMs, zone)}</time>
                {n.revisionId && n.revisionId !== t.currentRev && (
                  <span className="note-rev"> on an earlier version{revNames.get(n.revisionId) ? `: ${revNames.get(n.revisionId)}` : ''}</span>
                )}
              </p>
            </li>
          ))}
          {pending && (
            <li className="note pending">
              <p className="note-body">{pending.body}</p>
              <p className="note-meta">{pending.failed ? <>
                <span role="alert">{pending.failed}</span>{' '}
                <button type="button" className="link" onClick={() => void send(pending)}>Retry</button>{' '}
                <button type="button" className="link" onClick={() => { setDraft(pending.body); setPending(null) }}>Edit</button>
              </> : 'Saving…'}</p>
            </li>
          )}
        </ol>
      </div>
      <form className="composer" onSubmit={(e) => { e.preventDefault(); post() }}>
        <label className="visually-hidden" htmlFor="note-input">New comment</label>
        <textarea id="note-input" rows={2} value={draft} maxLength={8000} placeholder="Add a comment"
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); post() } }} />
        <button type="submit" className="btn primary" disabled={!draft.trim() || Boolean(pending && !pending.failed)}>Send</button>
      </form>
    </Sheet>
  )
}
