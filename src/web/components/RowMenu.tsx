import type { TrackSummary } from '../../shared/dto'
import { backend } from '../backend'
import { Sheet } from './Sheet'

interface Props { t: TrackSummary; anchor: DOMRect | null; onClose: () => void; onComments: () => void; onEdit: () => void; onDelete?: () => void }

/** Always the same three actions, in this order. A dialog of plain buttons (not role=menu). */
export function RowMenu({ t, anchor, onClose, onComments, onEdit, onDelete }: Props) {
  const verified = ['verified', 'encoding', 'ready', 'preview_failed'].includes(t.phase)
  const why = t.phase === 'received' ? 'The original is still being checked.' : null
  return (
    <Sheet label={`Options for ${t.title}`} onClose={onClose} variant="menu" anchor={anchor}>
      <p className="menu-title">{t.title}</p>
      <div className="menu-actions">
        <button type="button" className="menu-item" autoFocus onClick={onComments}>
          Comments{t.noteCount > 0 && <span className="count" aria-label={`${t.noteCount} comments`}>{t.noteCount}</span>}
        </button>
        {verified ? (
          <a className="menu-item" href={backend().originalUrl(t.currentRev)} download onClick={() => setTimeout(onClose, 50)}>
            Download <span className="menu-hint">{t.sourceName}</span>
          </a>
        ) : (
          <button type="button" className="menu-item" aria-disabled="true" aria-describedby="dl-why">Download <span className="menu-hint" id="dl-why">{why}</span></button>
        )}
        <button type="button" className="menu-item" onClick={onEdit}>Edit file</button>
        {onDelete && <><hr className="menu-sep" /><button type="button" className="menu-item danger" onClick={onDelete}>Delete…</button></>}
      </div>
    </Sheet>
  )
}
