import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import type { TrackSummary } from '../../shared/dto'
import { formatGalleryDate } from '../../shared/time'
import { backend } from '../backend'
import { pressLight, schedule } from '../optics'
import { next, playTrack, previous, toggle, usePlayer } from '../player'
import { useGallery } from '../store'
import { Glyph, Icon } from './Glyph'
import { SeekBar } from './SeekBar'

const SETTLE_MS = 140

/**
 * The enlarged player: a vertical snap scroller with one slide per queued recording. Coming to rest
 * on another slide plays it; a tap in the middle pauses. When the recording changes for any other
 * reason (ended, next/previous, lock screen) the scroller follows.
 */
export function NowPlaying({ zone, onClose }: { zone: string; onClose: () => void }) {
  const p = usePlayer()
  const { byId } = useGallery()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)

  const slides = useMemo(() => {
    const list = p.queueIds.map((id) => byId.get(id)).filter((t): t is TrackSummary => !!t && backend().playable(t))
    // A recording started from outside the current filter is not part of its own queue.
    const current = p.trackId ? byId.get(p.trackId) : undefined
    return current && !list.includes(current) ? [current, ...list] : list
  }, [p.queueIds, p.trackId, byId])
  const active = slides.findIndex((t) => t.id === p.trackId)

  /** The slide the scroller last came to rest on, or is being moved to by us. */
  const rest = useRef(-1)
  const touching = useRef(false)
  /** Swipes since the last rest: each may move one recording. Zero for wheel and keyboard scrolling. */
  const swipes = useRef(0)
  const timer = useRef(0)

  const moveTo = useCallback((i: number, smooth: boolean) => {
    const el = scrollRef.current
    if (!el || i < 0) return
    rest.current = i
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches
    el.scrollTo({ top: i * el.clientHeight, behavior: smooth && !calm ? 'smooth' : 'instant' })
  }, [])

  const settle = useCallback(() => {
    const el = scrollRef.current
    if (!el || touching.current || !el.clientHeight) return
    const seen = Math.max(0, Math.min(slides.length - 1, Math.round(el.scrollTop / el.clientHeight)))
    const reach = swipes.current || Infinity
    const i = Math.max(rest.current - reach, Math.min(rest.current + reach, seen))
    swipes.current = 0
    if (i !== seen) { el.scrollTo({ top: i * el.clientHeight, behavior: 'smooth' }) }
    if (i !== rest.current) {
      rest.current = i
      const t = slides[i]
      if (t && i !== active) playTrack(t, slides.map((x) => x.id))
    } else if (i !== active) moveTo(active, true) // the recording changed while a finger held the view
  }, [slides, active, moveTo])
  const settleRef = useRef(settle)
  useEffect(() => { settleRef.current = settle }, [settle])
  const armSettle = useCallback(() => {
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => settleRef.current(), SETTLE_MS)
  }, [])

  useLayoutEffect(() => {
    const d = dialogRef.current!
    if (!d.open) d.showModal()
    document.documentElement.classList.add('modal-open')
    d.focus({ preventScroll: true }) // the dialog itself: Space and arrows work without a frame around the screen
    return () => {
      clearTimeout(timer.current)
      document.documentElement.classList.remove('modal-open')
      if (d.open) d.close() // also returns focus to the control that opened it
      schedule()
    }
  }, [])

  // Follow the player. The first placement is immediate; later ones glide.
  const activeId = slides[active]?.id
  const placed = useRef<string | undefined>(undefined)
  useLayoutEffect(() => {
    if (active < 0) return
    const changed = placed.current !== undefined && placed.current !== activeId
    placed.current = activeId
    if (rest.current !== active && !touching.current) moveTo(active, changed)
  }, [active, activeId, moveTo])

  // Rotation or a changing browser toolbar resizes the slides: stay on the same one.
  useEffect(() => {
    const el = scrollRef.current!
    let h = el.clientHeight
    const ro = new ResizeObserver(() => { if (el.clientHeight !== h) { h = el.clientHeight; moveTo(rest.current, false) } })
    ro.observe(el)
    return () => ro.disconnect()
  }, [moveTo])

  const stopped = p.actual === 'blocked' || p.actual === 'error'
  const isPlaying = p.desiredPlaying && !stopped
  const busy = p.actual === 'loading' || p.actual === 'waiting'
  const status = p.actual === 'blocked' ? 'Tap to play' : busy ? 'Loading…' : p.message ?? ''

  return (
    <dialog ref={dialogRef} className="now-playing" tabIndex={-1} aria-label="Now playing"
      onClick={(e) => e.stopPropagation()}
      onCancel={(e) => { e.preventDefault(); onClose() }}
      onKeyDown={(e) => {
        if (e.key === ' ' && e.target === dialogRef.current) { e.preventDefault(); toggle(); return }
        if ((e.target as Element).closest('input') || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return
        e.preventDefault()
        const t = slides[active + (e.key === 'ArrowDown' ? 1 : -1)]
        if (t) playTrack(t, slides.map((x) => x.id))
      }}>
      <div ref={scrollRef} className="np-scroll" onScroll={armSettle}
        onTouchStart={() => { touching.current = true; swipes.current++ }}
        onTouchEnd={(e) => { touching.current = e.touches.length > 0; armSettle() }}
        onTouchCancel={() => { touching.current = false; armSettle() }}>
        {slides.map((t, i) => {
          const isActive = i === active
          return (
            <section key={t.id} className={`np-slide${isActive ? ' is-active' : ''}`} inert={!isActive}>
              {Math.abs(i - active) <= 2 && <>
                <button type="button" className="np-hit" aria-label={`${isActive && isPlaying ? 'Pause' : 'Play'} ${t.title}`} onClick={toggle}>
                  <Glyph className="np-glyph" />
                  {isActive && !isPlaying && <span className="np-sign"><Icon name={stopped ? 'play' : 'pause'} size={48} /></span>}
                  <span className="np-text">
                    <span className="np-title">{t.title}</span>
                    <span className="np-date">{formatGalleryDate(t.galleryMs, zone)}</span>
                  </span>
                </button>
              </>}
            </section>
          )
        })}
      </div>
      <header className="np-head">
        <button type="button" className="np-close surface" aria-label="Close player" onClick={onClose}><Icon name="close" /></button>
        <p className={`np-status${busy ? ' is-busy' : ''}`} aria-live="polite">{status}</p>
        {slides.length > 1 && active >= 0 && <span className="np-count">{active + 1} of {slides.length}</span>}
      </header>
      <footer className="np-foot">
        <SeekBar title={p.title} />
        <div className="np-controls">
          <button type="button" className="t-btn press" aria-label="Previous" onPointerDown={pressLight} onClick={previous}><span className="press-visual"><Icon name="prev" size={28} /></span></button>
          <button type="button" className="t-btn t-play press" aria-label={isPlaying ? 'Pause' : 'Play'} onPointerDown={pressLight} onClick={toggle}>
            <span className="press-visual"><Icon name={isPlaying ? 'pause' : 'play'} size={34} /></span>
          </button>
          <button type="button" className="t-btn press" aria-label="Next" onPointerDown={pressLight} onClick={next}><span className="press-visual"><Icon name="next" size={28} /></span></button>
        </div>
      </footer>
    </dialog>
  )
}
