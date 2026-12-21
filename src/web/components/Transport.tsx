import { useEffect, useRef, useState } from 'react'
import { formatDuration } from '../../shared/time'
import { media, next, playNewVersion, previous, seek, toggle, usePlayer } from '../player'
import { useGallery } from '../store'
import { useOptical, pressLight } from '../optics'
import { Icon } from './Glyph'

export function Transport() {
  const p = usePlayer()
  const { byId } = useGallery()
  const ref = useRef<HTMLElement>(null)
  const rangeRef = useRef<HTMLInputElement>(null)
  const elapsedRef = useRef<HTMLSpanElement>(null)
  const dragging = useRef(false)
  const [, force] = useState(0)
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

  // Draw only the small playhead while visible; no root state updates per frame.
  useEffect(() => {
    let raf = 0
    const tick = () => {
      if (!dragging.current && rangeRef.current) {
        const d = Number.isFinite(media.duration) ? media.duration : p.duration
        rangeRef.current.max = String(Number.isFinite(d) ? d : 0)
        rangeRef.current.value = String(media.currentTime)
        const text = `${formatDuration(media.currentTime * 1000)} of ${formatDuration(Number.isFinite(d) ? d * 1000 : null)}`
        rangeRef.current.setAttribute('aria-valuetext', text)
        if (elapsedRef.current) elapsedRef.current.textContent = formatDuration(media.currentTime * 1000)
      }
      if (!media.paused && document.visibilityState === 'visible') raf = requestAnimationFrame(tick)
    }
    tick()
    const restart = () => { cancelAnimationFrame(raf); tick() }
    media.addEventListener('play', restart); media.addEventListener('seeked', restart); media.addEventListener('loadedmetadata', restart)
    media.addEventListener('timeupdate', () => { if (document.visibilityState !== 'visible' || media.paused) tick() })
    document.addEventListener('visibilitychange', restart)
    return () => { cancelAnimationFrame(raf); media.removeEventListener('play', restart); media.removeEventListener('seeked', restart); media.removeEventListener('loadedmetadata', restart); document.removeEventListener('visibilitychange', restart) }
  }, [p.trackId, p.duration])

  // Native input/change (React's onChange is the input event): show interim position, throttle
  // interim seeks while dragging, and commit a precise currentTime on release or key press.
  useEffect(() => {
    const el = rangeRef.current
    if (!el) return
    let lastInterim = 0
    const onInput = () => {
      dragging.current = true
      const v = Number(el.value)
      const text = formatDuration(v * 1000)
      if (elapsedRef.current) elapsedRef.current.textContent = text
      el.setAttribute('aria-valuetext', `${text} of ${formatDuration(Number(el.max) * 1000)}`)
      const now = performance.now()
      if (now - lastInterim > 250) { lastInterim = now; seek(v) }
    }
    const onChange = () => { seek(Number(el.value)); dragging.current = false; force((n) => n + 1) }
    el.addEventListener('input', onInput)
    el.addEventListener('change', onChange)
    return () => { el.removeEventListener('input', onInput); el.removeEventListener('change', onChange) }
  }, [p.trackId])

  if (!p.trackId) return null
  const t = byId.get(p.trackId)
  const newer = t && t.phase === 'ready' && t.currentRev !== p.revisionId
  const isPlaying = p.desiredPlaying && p.actual !== 'blocked' && p.actual !== 'error'
  const busy = p.actual === 'loading' || p.actual === 'waiting' || p.actual === 'seeking'
  const d = Number.isFinite(p.duration) ? p.duration : 0
  // While an older revision plays, keep the title it started with; never label it as the new mix.
  const title = newer ? p.title : (t?.title ?? p.title)
  const status = p.actual === 'blocked' ? 'Tap to play' : p.actual === 'error' ? p.message : busy ? 'Loading…' : null

  return (
    <section ref={ref} className="transport surface" aria-label="Player">
      <div className="transport-top">
        <div className="transport-text">
          <p className="transport-title">{title}</p>
          <p className="transport-sub" aria-live="polite">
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
      <div className="seek-row">
        <span className="time" ref={elapsedRef}>0:00</span>
        <input ref={rangeRef} className="seek" type="range" min={0} max={d || 0} step="any" defaultValue={0} aria-label={`Seek in ${title}`}
          onPointerDown={() => { dragging.current = true }} onBlur={() => { dragging.current = false }} />
        <span className="time">{formatDuration(d ? d * 1000 : null)}</span>
      </div>
    </section>
  )
}
