import { useState } from 'react'
import type { TrackSummary } from '../../shared/dto'
import { Sheet } from './Sheet'

/** Confirmation before a permanent delete: says exactly what goes and that it can't be undone. */
export function DeleteSheet({ t, onClose, onConfirm }: { t: TrackSummary; onClose: () => void; onConfirm: () => Promise<void> }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  return (
    <Sheet label={`Delete ${t.title}`} onClose={onClose} variant="menu">
      <div className="confirm">
        <h2>Delete “{t.title}”?</h2>
        <p>This removes the recording, every earlier version and {t.noteCount === 1 ? 'its comment' : t.noteCount > 1 ? `its ${t.noteCount} comments` : 'its comments'} from your storage, on all your devices. It can’t be undone.</p>
        {error && <p className="field-error" role="alert">{error}</p>}
        <div className="notice-actions">
          <button type="button" className="btn danger" disabled={busy} onClick={async () => {
            setBusy(true); setError(null)
            try { await onConfirm() } catch (e) { setError((e as Error).message); setBusy(false) }
          }}>{busy ? 'Deleting…' : 'Delete'}</button>
          <button type="button" className="btn ghost" autoFocus onClick={onClose}>Cancel</button>
        </div>
      </div>
    </Sheet>
  )
}
