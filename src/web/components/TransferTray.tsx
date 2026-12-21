import { useEffect, useMemo, useState } from 'react'
import type { RejectedSummary } from '../../shared/dto'
import { formatBytes } from '../../shared/time'
import { ACCEPT_ATTRIBUTE } from '../../shared/text'
import { cancel, clearFinished, dismiss, reselect, resume, useUploads, type UploadItem } from '../upload/controller'
import { useGallery } from '../store'
import { Icon } from './Glyph'

const DISMISSED = 'ag.dismissedRejected'
function loadDismissed(): Set<string> { try { return new Set(JSON.parse(localStorage.getItem(DISMISSED) ?? '[]') as string[]) } catch { return new Set() } }

function describe(i: UploadItem, prep: string | null): string {
  switch (i.phase) {
    case 'queued': return 'Waiting'
    case 'checking': return 'Checking audio…'
    case 'preparing': return 'Saved. Making listening copy — keep this page open a moment'
    case 'sending': return `Sending ${Math.floor(((i.acked + i.inflight) / i.size) * 100)}%`
    case 'retrying': return i.message ?? 'Retrying…'
    case 'paused': return i.message ?? 'Paused'
    case 'finishing': return 'Saving on the server…'
    case 'saved': return i.message ?? prep ?? 'Saved'
    case 'failed': return i.message ?? 'Failed'
    case 'rejected': return `Not added. ${i.message ?? ''}`
    case 'needs-file': return i.message ?? 'Choose the file again to resume'
    case 'cancelled': return 'Cancelled'
  }
}

export function TransferTray({ onChooseFiles }: { onChooseFiles: () => void }) {
  const uploads = useUploads()
  const { byId, data } = useGallery()
  const [open, setOpen] = useState(true)
  const [autoClosed, setAutoClosed] = useState(false)
  const [dismissed, setDismissed] = useState(loadDismissed)
  useEffect(() => localStorage.setItem(DISMISSED, JSON.stringify([...dismissed].slice(-200))), [dismissed])
  // Once everything is received and nothing needs attention, fold the details away.
  const settled = uploads.length > 0 && uploads.every((u) => ['saved', 'cancelled'].includes(u.phase))
  useEffect(() => {
    if (settled && !autoClosed) { const id = setTimeout(() => { setOpen(false); setAutoClosed(true) }, 2500); return () => clearTimeout(id) }
    if (!settled && autoClosed) { setAutoClosed(false); setOpen(true) }
  }, [settled, autoClosed])

  const rejected: RejectedSummary[] = useMemo(() => (data?.rejected ?? []).filter((r) => !dismissed.has(r.revId) && Date.now() - r.createdMs < 7 * 864e5), [data, dismissed])
  const visible = uploads.filter((u) => u.phase !== 'cancelled')
  if (!visible.length && !rejected.length) return null

  const prepOf = (u: UploadItem): string | null => {
    if (!u.trackId) return null
    const t = byId.get(u.trackId)
    if (!t) { const rj = data?.rejected.find((r) => r.revId === u.revId); return rj ? `Not added. ${rj.errorMessage}` : 'Saved. Checking audio' }
    const phase = u.intent.kind === 'replace' ? (t.candidate?.revId === u.revId ? t.candidate.phase : t.currentRev === u.revId ? 'ready' : 'ready') : t.phase
    if (phase === 'ready') return 'Ready to play'
    if (phase === 'received') return 'Saved. Checking audio'
    if (phase === 'verified' || phase === 'encoding') return 'Saved. Preparing listening copy'
    if (phase === 'preview_failed') return 'Saved. Listening copy failed, original is safe'
    if (phase === 'conflict') return 'Saved. Needs a decision in Edit file'
    if (phase === 'rejected') return `Not used. ${t.candidate?.errorMessage ?? ''}`
    return 'Saved'
  }
  const total = visible.length
  const saved = visible.filter((u) => u.phase === 'saved' || u.phase === 'preparing').length
  const ready = visible.filter((u) => prepOf(u) === 'Ready to play').length
  const bytes = visible.reduce((a, u) => a + u.size, 0)
  const sent = visible.reduce((a, u) => a + (u.phase === 'saved' || u.phase === 'preparing' ? u.size : Math.min(u.size, u.acked + u.inflight)), 0)
  // Safe once nothing is still uploading or being prepared here; rejected files have nothing left to send.
  const inFlight = visible.some((u) => ['queued', 'checking', 'sending', 'retrying', 'finishing', 'preparing', 'paused', 'needs-file'].includes(u.phase))
  const allSaved = total > 0 && !inFlight
  const safe = allSaved && saved > 0
  const failedCount = visible.filter((u) => ['rejected', 'failed', 'paused', 'needs-file'].includes(u.phase)).length + rejected.length
  const summary = total ? `${saved} of ${total} saved${ready ? `, ${ready} ready` : ''}` : `${rejected.length} not added`

  return (
    <section className="tray" aria-label="Uploads">
      <button type="button" className="tray-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="tray-summary">{summary}{safe ? <span className="tray-safe">. Safe to close this page.</span> : null}
          {failedCount > 0 && <span className="tray-safe">{safe ? ' ' : '. '}{failedCount} need{failedCount === 1 ? 's' : ''} attention.</span>}</span>
        {total > 0 && !allSaved && <span className="tray-bar" aria-hidden="true"><span style={{ width: `${bytes ? (sent / bytes) * 100 : 0}%` }} /></span>}
        <Icon name="chevron" size={16} />
      </button>
      {open && (
        <ul className="tray-list">
          {visible.map((u) => (
            <li key={u.localId} className={`tray-item is-${u.phase}`}>
              <div className="tray-name"><span className="tray-file">{u.name}</span><span className="hint">{formatBytes(u.size)}{u.intent.kind === 'replace' ? ' · replacement' : ''}</span></div>
              <div className="tray-state">{describe(u, prepOf(u))}</div>
              <div className="tray-actions">
                {u.phase === 'paused' && <button type="button" className="btn small" onClick={() => resume(u.localId)}>Resume</button>}
                {u.phase === 'failed' && <button type="button" className="btn small" onClick={() => resume(u.localId)}>Retry</button>}
                {u.phase === 'needs-file' && (
                  <label className="btn small">Choose file<input type="file" accept={ACCEPT_ATTRIBUTE} className="visually-hidden"
                    onChange={(e) => { const f = e.target.files?.[0]; if (f) void reselect(u.localId, f); e.target.value = '' }} /></label>
                )}
                {['queued', 'sending', 'retrying', 'paused', 'failed', 'needs-file'].includes(u.phase) &&
                  <button type="button" className="btn ghost small" onClick={() => void cancel(u.localId)}>Cancel</button>}
                {u.phase === 'rejected' && <><button type="button" className="btn small" onClick={onChooseFiles}>Choose another file</button>
                  <button type="button" className="btn ghost small" onClick={() => dismiss(u.localId)}>Dismiss</button></>}
              </div>
            </li>
          ))}
          {rejected.filter((r) => !uploads.some((u) => u.revId === r.revId)).map((r) => (
            <li key={r.revId} className="tray-item is-rejected">
              <div className="tray-name"><span className="tray-file">{r.sourceName}</span><span className="hint">{formatBytes(r.bytes)}</span></div>
              <div className="tray-state">Not added. {r.errorMessage}</div>
              <div className="tray-actions">
                <button type="button" className="btn small" onClick={onChooseFiles}>Choose another file</button>
                <button type="button" className="btn ghost small" onClick={() => setDismissed(new Set([...dismissed, r.revId]))}>Dismiss</button>
              </div>
            </li>
          ))}
          {visible.some((u) => ['saved', 'rejected'].includes(u.phase)) && (
            <li className="tray-foot"><button type="button" className="link" onClick={clearFinished}>Clear finished</button></li>
          )}
        </ul>
      )}
    </section>
  )
}
