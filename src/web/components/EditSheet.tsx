import { useCallback, useEffect, useRef, useState } from 'react'
import { KINDS, type Kind, type PatchFields, type RevisionDescriptor, type TrackDetail, type TrackSummary } from '../../shared/dto'
import { civilToMs, formatBytes, formatDuration, formatGalleryDate, msToCivil, type CivilResult } from '../../shared/time'
import { ACCEPT_ATTRIBUTE, validateTitle } from '../../shared/text'
import { api, ApiError, originalUrl } from '../api'
import { refresh } from '../store'
import { addFiles, isSupportedName, replaceIntent } from '../upload/controller'
import { peekWav, type PeekInfo } from '../upload/wavinfo'
import { Sheet } from './Sheet'
import { Icon } from './Glyph'
import { KIND_LABEL } from './FilterSheet'

interface Props { t: TrackSummary; zone: string; onClose: () => void }
interface Form { title: string; date: string; time: string; kind: Kind }

function initialForm(t: TrackSummary, zone: string): Form {
  const c = msToCivil(t.galleryMs, zone)
  return { title: t.title, date: c.date, time: c.time, kind: t.kind }
}

export function EditSheet({ t, zone, onClose }: Props) {
  const [base, setBase] = useState(() => ({ seq: t.editSeq, form: initialForm(t, zone) }))
  const [form, setForm] = useState<Form>(base.form)
  const [offsetChoice, setOffsetChoice] = useState<'earlier' | 'later' | null>(null)
  const [replacement, setReplacement] = useState<{ file: File; info: PeekInfo } | null>(null)
  const [detail, setDetail] = useState<TrackDetail | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [stale, setStale] = useState<TrackSummary | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirmRestore, setConfirmRestore] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)
  const pickerRef = useRef<HTMLInputElement>(null)

  const dirty = form.title !== base.form.title || form.date !== base.form.date || form.time !== base.form.time || form.kind !== base.form.kind || replacement !== null
  const loadDetail = useCallback(async () => {
    try { setDetail(await api<TrackDetail>(`/api/tracks/${t.id}`)) } catch (e) { setError((e as Error).message) }
  }, [t.id])
  useEffect(() => { void loadDetail() }, [loadDetail, t.editSeq, t.candidate?.phase, t.phase])

  // Another device changed the track: refresh untouched forms, warn on dirty ones.
  const externalChange = t.editSeq !== base.seq
  useEffect(() => {
    if (externalChange && !dirty) { const f = initialForm(t, zone); setBase({ seq: t.editSeq, form: f }); setForm(f) }
  }, [externalChange, dirty, t, zone])

  const civil: CivilResult = civilToMs({ date: form.date, time: form.time }, zone)
  const timeTouched = form.date !== base.form.date || form.time !== base.form.time

  function buildPatch(): PatchFields | string {
    const p: PatchFields = {}
    if (form.title !== base.form.title) {
      const v = validateTitle(form.title)
      if (!v) return 'Title must be 1–240 characters.'
      p.title = v
    }
    if (form.kind !== base.form.kind) p.kind = form.kind
    if (timeTouched) {
      if (civil.kind === 'invalid') return 'Enter a valid date and time.'
      if (civil.kind === 'gap') return civil.message
      if (civil.kind === 'ambiguous') {
        if (!offsetChoice) return 'This time happens twice (clocks go back). Choose which one.'
        p.galleryMs = offsetChoice === 'earlier' ? civil.earlierMs : civil.laterMs
      } else p.galleryMs = civil.ms
    }
    return p
  }

  async function save(seq = base.seq) {
    const patch = buildPatch()
    if (typeof patch === 'string') { setError(patch); return }
    setError(null)
    if (replacement) {
      addFiles([replacement.file], replaceIntent(t.id, seq, patch))
      onClose()
      return
    }
    if (!Object.keys(patch).length) { onClose(); return }
    setBusy(true)
    try {
      await api(`/api/tracks/${t.id}`, { method: 'PATCH', json: { editSeq: seq, ...patch } })
      await refresh()
      onClose()
    } catch (e) {
      if (e instanceof ApiError && e.code === 'stale_edit') setStale((e.body.track as TrackSummary) ?? t)
      else setError((e as Error).message)
    } finally { setBusy(false) }
  }

  async function act(path: string, json: unknown, after?: () => void) {
    setBusy(true); setError(null)
    try { await api(path, { json }); await refresh(); await loadDetail(); after?.() } catch (e) {
      if (e instanceof ApiError && e.code === 'stale_edit') setStale((e.body.track as TrackSummary) ?? t)
      else setError((e as Error).message)
    } finally { setBusy(false) }
  }

  async function choose(file: File | undefined) {
    if (!file) return
    if (!isSupportedName(file.name)) { setError('Only WAV files are supported in this version.'); return }
    if (file.size === 0) { setError('That file is empty (0 bytes).'); return }
    setError(null)
    setReplacement({ file, info: await peekWav(file) })
  }

  const cand = t.candidate
  const candPending = cand && ['received', 'verified', 'encoding'].includes(cand.phase)
  const current = detail?.revisions.find((r) => r.isCurrent)
  const history = detail?.revisions.filter((r) => !r.isCandidate) ?? []

  return (
    <Sheet label={`Edit ${t.title}`} onClose={onClose} className="edit">
      <header className="sheet-head">
        <h2>Edit file</h2>
        <button type="button" className="icon-btn" aria-label="Close without saving" onClick={onClose}><Icon name="close" /></button>
      </header>
      <form className="sheet-scroll edit-form" onSubmit={(e) => { e.preventDefault(); void save() }}>
        {externalChange && dirty && (
          <div className="notice" role="status">
            This track was changed on another device. <button type="button" className="link" onClick={() => { const f = initialForm(t, zone); setBase({ seq: t.editSeq, form: f }); setForm(f); setReplacement(null) }}>Load the latest details</button> or keep editing and save to review.
          </div>
        )}
        {stale && (
          <div className="notice" role="alert">
            <p>Changed on another device while you were editing. Now: “{stale.title}”, {formatGalleryDate(stale.galleryMs, zone)}, {KIND_LABEL[stale.kind]}.</p>
            <div className="notice-actions">
              <button type="button" className="btn" onClick={() => { setBase((b) => ({ ...b, seq: stale.editSeq })); setStale(null); void save(stale.editSeq) }}>Apply my changes anyway</button>
              <button type="button" className="btn ghost" onClick={() => { const f = initialForm(stale, zone); setBase({ seq: stale.editSeq, form: f }); setForm(f); setStale(null) }}>Keep their version</button>
            </div>
          </div>
        )}

        <label className="field">Title
          <input value={form.title} maxLength={480} required onChange={(e) => setForm({ ...form, title: e.target.value })} />
        </label>
        <div className="pair">
          <label className="field">Date<input type="date" value={form.date} required onChange={(e) => { setForm({ ...form, date: e.target.value }); setOffsetChoice(null) }} /></label>
          <label className="field">Time (24-hour)<input type="text" inputMode="numeric" autoComplete="off" pattern="([01]?[0-9]|2[0-3]):[0-5][0-9]" placeholder="22:14"
            value={form.time} required maxLength={5}
            onChange={(e) => { setForm({ ...form, time: e.target.value }); setOffsetChoice(null) }}
            onBlur={(e) => { const m = /^(\d{1,2})[:.]?(\d{2})$/.exec(e.target.value.trim()); if (m && Number(m[1]) < 24) setForm((f) => ({ ...f, time: `${m[1]!.padStart(2, '0')}:${m[2]}` })) }} /></label>
        </div>
        <p className="hint">Time in {zone.replace('_', ' ')}. The date sets the order of the list.</p>
        {timeTouched && civil.kind === 'gap' && <p className="field-error" role="alert">{civil.message}</p>}
        {timeTouched && civil.kind === 'ambiguous' && (
          <fieldset className="field">
            <legend>{form.time} happens twice on {form.date}. Which one?</legend>
            <label className="chip"><input type="radio" name="offset" checked={offsetChoice === 'earlier'} onChange={() => setOffsetChoice('earlier')} />First (summer time, {civil.earlierOffset})</label>
            <label className="chip"><input type="radio" name="offset" checked={offsetChoice === 'later'} onChange={() => setOffsetChoice('later')} />Second (winter time, {civil.laterOffset})</label>
          </fieldset>
        )}
        <label className="field">Type
          <select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as Kind })}>
            {KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
          </select>
        </label>

        <section className="replace" aria-labelledby="replace-h">
          <h3 id="replace-h">Replace audio</h3>
          {candPending ? (
            <p className="notice" role="status">A new version ({cand!.sourceName}) is being prepared. The current one keeps playing until it is ready.</p>
          ) : (
            <div className={`dropzone${dragging ? ' is-over' : ''}`}
              onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); e.stopPropagation(); setDragging(true) } }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => { if (!e.dataTransfer.types.includes('Files')) return; e.preventDefault(); e.stopPropagation(); setDragging(false); void choose(e.dataTransfer.files[0]) }}>
              <input ref={pickerRef} type="file" accept={ACCEPT_ATTRIBUTE} className="visually-hidden" id="replace-input"
                onChange={(e) => { void choose(e.target.files?.[0]); e.target.value = '' }} />
              <label htmlFor="replace-input" className="btn">Choose a new WAV</label>
              <span className="hint">or drop one here. Title, date, type and comments stay.</span>
            </div>
          )}
          {replacement && (
            <div className="compare" aria-live="polite">
              <dl>
                <div><dt>Current</dt><dd>{t.sourceName}<br /><span className="hint">{formatDuration(t.durationMs)} · {formatBytes(t.size)}</span></dd></div>
                <div><dt>New</dt><dd>{replacement.file.name}<br /><span className="hint">{formatDuration(replacement.info.durationMs)} · {formatBytes(replacement.file.size)}</span></dd></div>
              </dl>
              <p className="hint">Nothing changes until you save. The new file is checked first; your edits are published together with it.</p>
              <button type="button" className="link" onClick={() => setReplacement(null)}>Remove selection</button>
            </div>
          )}
        </section>

        {cand?.phase === 'conflict' && detail && (
          <section className="notice" aria-label="New version needs a decision">
            <p>The new version {cand.sourceName} is ready, but this track was edited elsewhere while it was prepared.</p>
            {detail.candidatePatch && Object.keys(detail.candidatePatch).length > 0 && (
              <p className="hint">Edits saved with it: {[detail.candidatePatch.title && `title “${detail.candidatePatch.title}”`, detail.candidatePatch.kind && `type ${KIND_LABEL[detail.candidatePatch.kind]}`, detail.candidatePatch.galleryMs && `date ${formatGalleryDate(detail.candidatePatch.galleryMs, zone)}`].filter(Boolean).join(', ')}.</p>
            )}
            <div className="notice-actions">
              {detail.candidatePatch && Object.keys(detail.candidatePatch).length > 0 &&
                <button type="button" className="btn" disabled={busy} onClick={() => void act(`/api/tracks/${t.id}/candidate`, { action: 'publish', applyEdits: true, editSeq: t.editSeq })}>Use new file with those edits</button>}
              <button type="button" className="btn" disabled={busy} onClick={() => void act(`/api/tracks/${t.id}/candidate`, { action: 'publish', applyEdits: false, editSeq: t.editSeq })}>Use new file, keep current details</button>
              <button type="button" className="btn ghost" disabled={busy} onClick={() => void act(`/api/tracks/${t.id}/candidate`, { action: 'dismiss', editSeq: t.editSeq })}>Keep current file</button>
            </div>
          </section>
        )}
        {cand && (cand.phase === 'rejected' || cand.phase === 'preview_failed') && (
          <section className="notice" role="status">
            <p>The new version {cand.sourceName} could not be used: {cand.errorMessage ?? 'unknown reason'}</p>
            <div className="notice-actions">
              {cand.phase === 'preview_failed' && <button type="button" className="btn" disabled={busy} onClick={() => void act(`/api/revisions/${cand.revId}/retry`, {})}>Retry preparing</button>}
              <button type="button" className="btn ghost" disabled={busy} onClick={() => void act(`/api/tracks/${t.id}/candidate`, { action: 'dismiss', editSeq: t.editSeq })}>Dismiss</button>
            </div>
          </section>
        )}
        {(t.phase === 'preview_failed' || (t.phase === 'received' && t.errorMessage)) && (
          <section className="notice" role="status">
            <p>{t.phase === 'preview_failed' ? 'The listening copy could not be made. The original WAV is safe and can be downloaded.' : 'The audio could not be checked yet.'} {t.errorMessage}</p>
            <button type="button" className="btn" disabled={busy} onClick={() => void act(`/api/revisions/${t.currentRev}/retry`, {})}>Retry</button>
          </section>
        )}

        {t.warnings.length > 0 && <p className="notice" role="note">{t.warnings.join(' ')}</p>}
        {history.length > 1 && (
          <section className="versions" aria-labelledby="versions-h">
            <h3 id="versions-h">Previous versions</h3>
            <ul>
              {history.map((r: RevisionDescriptor) => (
                <li key={r.id} className="version">
                  <div>
                    <span className="version-name">{r.sourceName}</span>{r.isCurrent && <span className="tag">Current</span>}
                    <span className="hint version-meta">Added {formatGalleryDate(r.createdMs, zone)}{r.restoredMs ? `, restored ${formatGalleryDate(r.restoredMs, zone)}` : ''} · {formatDuration(r.durationMs)} · {formatBytes(r.bytes)}</span>
                  </div>
                  <div className="version-actions">
                    {r.phase !== 'rejected' && r.phase !== 'received' && <a className="btn ghost small" href={originalUrl(r.id)} download>Download</a>}
                    {!r.isCurrent && r.phase === 'ready' && (confirmRestore === r.id ? (
                      <>
                        <button type="button" className="btn small" disabled={busy} onClick={() => void act(`/api/tracks/${t.id}/restore`, { revId: r.id, editSeq: t.editSeq }, () => setConfirmRestore(null))}>Make current</button>
                        <button type="button" className="btn ghost small" onClick={() => setConfirmRestore(null)}>Cancel</button>
                      </>
                    ) : <button type="button" className="btn ghost small" onClick={() => setConfirmRestore(r.id)}>Restore</button>)}
                  </div>
                </li>
              ))}
            </ul>
            {current && <p className="hint">Restoring keeps the title, date, type and comments.</p>}
          </section>
        )}
        {error && <p className="field-error" role="alert">{error}</p>}
      </form>
      <footer className="sheet-foot">
        <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
        <button type="button" className="btn primary" disabled={busy || !dirty} onClick={() => void save()}>{replacement ? 'Save changes and upload' : 'Save changes'}</button>
      </footer>
    </Sheet>
  )
}
