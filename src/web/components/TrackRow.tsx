import { memo } from 'react'
import type { TrackSummary } from '../../shared/dto'
import { formatDuration, formatGalleryDate } from '../../shared/time'
import { Glyph, Icon } from './Glyph'
import { pressLight } from '../optics'
import { backend } from '../backend'

export function statusLine(t: TrackSummary): string | null {
  switch (t.phase) {
    case 'received': return t.errorMessage ? 'Couldn’t check the audio — open Edit file to retry' : 'Checking audio'
    case 'verified': return backend().kind === 'b2' ? 'Preparing listening copy · plays the original' : 'Preparing listening copy'
    case 'encoding': return 'Preparing listening copy'
    case 'preview_failed': return backend().kind === 'b2' ? 'Plays the original WAV (no listening copy yet)' : 'Listening copy failed — original is safe'
    default: break
  }
  if (t.candidate) {
    const c = t.candidate
    if (['received', 'verified', 'encoding'].includes(c.phase)) return 'New version being prepared'
    if (c.phase === 'conflict') return 'New version waiting for your decision'
    if (c.phase === 'rejected' || c.phase === 'preview_failed') return 'New version couldn’t be used'
  }
  return null
}

interface Props {
  t: TrackSummary
  zone: string
  isCurrent: boolean
  playing: boolean
  onPlay: (t: TrackSummary) => void
  onMenu: (t: TrackSummary, anchor: HTMLElement) => void
}

export const TrackRow = memo(function TrackRow({ t, zone, isCurrent, playing, onPlay, onMenu }: Props) {
  const status = statusLine(t)
  const playable = backend().playable(t)
  const glyph = isCurrent ? 'current' : !playable ? 'pending' : 'idle'
  const verb = isCurrent && playing ? 'Pause' : 'Play'
  return (
    <li className={`row${isCurrent ? ' is-current' : ''}${playable ? '' : ' is-pending'}`} data-track-id={t.id}>
      <button
        type="button"
        className="row-main press"
        aria-label={playable ? `${verb} ${t.title}` : `${t.title}, ${status ?? 'not playable yet'}`}
        aria-disabled={!playable}
        onPointerDown={pressLight}
        onClick={() => playable && onPlay(t)}
      >
        <span className="press-visual">
          <span className="row-glyph"><Glyph state={glyph} />{isCurrent && <span className="state-mark" aria-hidden="true" />}</span>
          <span className="row-text">
            <span className="row-title">{t.title}</span>
            <span className="row-meta">
              <time dateTime={new Date(t.galleryMs).toISOString()}>{formatGalleryDate(t.galleryMs, zone)}</time>
              {status && <span className="row-status">{status}</span>}
              {isCurrent && <span className="visually-hidden">, {playing ? 'Now playing' : 'Paused'}</span>}
            </span>
          </span>
          <span className="row-duration">{t.durationMs != null ? formatDuration(t.durationMs) : ''}</span>
        </span>
      </button>
      <button type="button" className="row-more" aria-label={`More options for ${t.title}`} aria-haspopup="dialog"
        onClick={(e) => onMenu(t, e.currentTarget)}>
        <Icon name="more" />
      </button>
    </li>
  )
})
