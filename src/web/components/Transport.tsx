import { useEffect, useRef, useState } from 'react'
import { next, playNewVersion, previous, toggle, usePlayer } from '../player'
import { useGallery } from '../store'
import { useOptical, pressLight } from '../optics'
import { Icon } from './Glyph'
import { NowPlaying } from './NowPlaying'
import { SeekBar } from './SeekBar'

export function Transport({ zone }: { zone: string }) {
  const p = usePlayer()
  const { byId } = useGallery()
  const ref = useRef<HTMLElement>(null)
  const [enlarged, setEnlarged] = useState(false)
  const active = p.trackId !== null
  useOptical(ref, { shape: 'rounded', radius: 22, rim: 6, displacement: 2 }, [active])

  // Reserve the transport height plus safe area for the list's padding and scroll-padding.
  useEffect(() => {
    const el = ref.current
    if (!el) { document.documentElement.style.setProperty('--transport-h', '0px'); return }
    const ro = new ResizeObserver(() => document.documentElement.style.setProperty('--transport-h', `${el.offsetHeight}px`))
    ro.observe(el)
    return () => { ro.disconnect(); document.documentElement.style.setProperty('--transport-h', '0px') }
  }, [active])

  if (!p.trackId) return null
  const t = byId.get(p.trackId)
  const newer = t && t.phase === 'ready' && t.currentRev !== p.revisionId
  const isPlaying = p.desiredPlaying && p.actual !== 'blocked' && p.actual !== 'error'
  const busy = p.actual === 'loading' || p.actual === 'waiting' || p.actual === 'seeking'
  // While an older revision plays, keep the title it started with; never label it as the new mix.
  const title = newer ? p.title : (t?.title ?? p.title)
  const status = p.actual === 'blocked' ? 'Tap to play' : p.actual === 'error' ? p.message : busy ? 'Loading…' : null

  /** Anywhere on the playback area enlarges it, except the controls and the strip around the seek bar. */
  const onArea = (e: React.MouseEvent) => { if (!(e.target as Element).closest('button, .seek-row')) setEnlarged(true) }

  return (<>
    <section ref={ref} className="transport surface" aria-label="Player" onClick={onArea}>
      <div className="transport-top">
        <div className="transport-text">
          <button type="button" className="transport-title" aria-label={`Enlarge player, ${title}`} aria-haspopup="dialog" onClick={() => setEnlarged(true)}>{title}</button>
          <p className={`transport-sub${busy ? ' is-busy' : ''}`} aria-live="polite">
            {newer ? (
              <button type="button" className="link new-version" onClick={playNewVersion}>New version available, play from start</button>
            ) : (status ?? p.message ?? '')}
          </p>
        </div>
        <div className="transport-controls">
          <button type="button" className="t-btn press" aria-label="Previous" onPointerDown={pressLight} onClick={previous}><span className="press-visual"><Icon name="prev" /></span></button>
          <button type="button" className="t-btn t-play press" aria-label={isPlaying ? `Pause ${title}` : `Play ${title}`} onPointerDown={pressLight} onClick={toggle}>
            <span className="press-visual"><Icon name={isPlaying ? 'pause' : 'play'} size={24} /></span>
          </button>
          <button type="button" className="t-btn press" aria-label="Next" onPointerDown={pressLight} onClick={next}><span className="press-visual"><Icon name="next" /></span></button>
        </div>
      </div>
      <SeekBar title={title} />
    </section>
    {enlarged && <NowPlaying zone={zone} onClose={() => setEnlarged(false)} />}
  </>)
}
