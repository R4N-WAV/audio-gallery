import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { TrackSummary } from '../shared/dto'
import { EMPTY_FILTERS, activeFilterCount, applyQuery, isSortKey, type Filters, type SortKey } from '../shared/sort'
import { ACCEPT_ATTRIBUTE } from '../shared/text'
import { refresh, resetEtag, retryNow, useGallery } from './store'
import { backend } from './backend'
import type { B2Backend } from './b2/backend'
import { vaultMissing } from './b2/vault'
import { ConnectScreen } from './components/ConnectScreen'
import { DevicesSheet } from './components/DevicesSheet'
import { DeleteSheet } from './components/DeleteSheet'
import { addFiles, setAnnouncer } from './upload/controller'
import { comeToFront, pause, playTrack, stop, prepare, toggle, usePlayer } from './player'
import { useOptical, pressLight, schedule } from './optics'
import { Toolbar } from './components/Toolbar'
import { TrackRow } from './components/TrackRow'
import { Transport } from './components/Transport'
import { TransferTray } from './components/TransferTray'
import { FilterSheet } from './components/FilterSheet'
import { RowMenu } from './components/RowMenu'
import { CommentsSheet } from './components/CommentsSheet'
import { EditSheet } from './components/EditSheet'
import { Icon } from './components/Glyph'

type SheetState =
  | { kind: 'menu'; trackId: string; anchor: DOMRect }
  | { kind: 'comments'; trackId: string }
  | { kind: 'edit'; trackId: string }
  | { kind: 'filters' }
  | { kind: 'devices'; setPassword?: boolean }
  | { kind: 'delete'; trackId: string }
  | null

const PAGE = 60
const coarse = matchMedia('(pointer: coarse)').matches

function initialSort(): SortKey {
  const s = new URLSearchParams(location.search).get('sort')
  return isSortKey(s) ? s : 'newest'
}

export function App() {
  const g = useGallery()
  const player = usePlayer()
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<SortKey>(initialSort)
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS)
  const [limit, setLimit] = useState(PAGE)
  const [sheet, setSheet] = useState<SheetState>(null)
  const [dragDepth, setDragDepth] = useState(0)
  const [notice, setNotice] = useState<string | null>(null)
  const [status, setStatus] = useState('')
  const [connectedNote, setConnectedNote] = useState(false)
  const invoker = useRef<HTMLElement | null>(null)
  const pickerRef = useRef<HTMLInputElement>(null)
  const addRef = useRef<HTMLButtonElement>(null)
  const sentinel = useRef<HTMLLIElement>(null)
  useOptical(addRef, { shape: 'circle' })
  useEffect(() => setAnnouncer(setStatus), [])

  const zone = g.data?.libraryZone ?? 'Europe/Oslo'
  const all = useMemo(() => g.data?.tracks ?? [], [g.data])

  // Newly inserted rows wait behind a pill while you are scrolled away from the top.
  const [known, setKnown] = useState<Set<string> | null>(null)
  const [atTop, setAtTop] = useState(true)
  useEffect(() => {
    const onScroll = () => setAtTop(window.scrollY < 120)
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [])
  useEffect(() => {
    if (!g.data) return
    if (known === null || atTop) setKnown(new Set(all.map((t) => t.id)))
  }, [g.data, atTop]) // eslint-disable-line react-hooks/exhaustive-deps
  const staged = known ? all.filter((t) => !known.has(t.id)) : []
  const shown = useMemo(() => all.filter((t) => !known || known.has(t.id)), [all, known])

  const results = useMemo(() => applyQuery(shown, query, filters, sort, zone), [shown, query, filters, sort, zone])
  // Keep the current song visible even when it leaves the filter.
  const visible = useMemo(() => {
    const slice = results.slice(0, limit)
    return slice
  }, [results, limit])
  const currentOutside = player.trackId && !results.some((t) => t.id === player.trackId) ? g.byId.get(player.trackId) ?? null : null
  const formats = useMemo(() => [...new Set(all.map((t) => t.format))].sort(), [all])
  // Fetch ahead so the next tap or swipe starts from this device.
  useEffect(() => {
    const id = setTimeout(() => prepare(results), 250)
    return () => clearTimeout(id)
  }, [results, player.trackId, player.actual])
  const filterCount = activeFilterCount(filters)
  const filtered = query.trim() !== '' || filterCount > 0

  useEffect(() => setLimit(PAGE), [query, filters, sort])
  useEffect(() => {
    const el = sentinel.current
    if (!el) return
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) setLimit((l) => l + PAGE) }, { rootMargin: '600px' })
    io.observe(el)
    return () => io.disconnect()
  }, [visible.length, results.length])

  const onPlay = useCallback((t: TrackSummary) => {
    if (player.trackId === t.id && player.revisionId === t.currentRev) { toggle(); return }
    // Snapshot the ordered playable ids at selection time.
    playTrack(t, results.filter((x) => backend().playable(x)).map((x) => x.id))
  }, [player.trackId, player.revisionId, results])

  const onMenu = useCallback((t: TrackSummary, anchor: HTMLElement) => {
    invoker.current = anchor
    setSheet({ kind: 'menu', trackId: t.id, anchor: anchor.getBoundingClientRect() })
  }, [])

  const closeSheet = useCallback(() => {
    setSheet(null)
    const el = invoker.current
    requestAnimationFrame(() => {
      if (el?.isConnected) el.focus()
      else if (el?.getAttribute('aria-label')) document.querySelector<HTMLElement>(`[aria-label="${CSS.escape(el.getAttribute('aria-label')!)}"]`)?.focus()
    })
  }, [])

  // Whole-page drop target for files; directories are ignored with an explanation.
  const isFileDrag = (e: React.DragEvent) => e.dataTransfer.types.includes('Files')
  function onDrop(e: React.DragEvent) {
    if (!isFileDrag(e)) return
    e.preventDefault()
    setDragDepth(0)
    const files: File[] = []
    let dirs = 0
    const items = e.dataTransfer.items
    for (let i = 0; i < items.length; i++) {
      const it = items[i]!
      const entry = typeof it.webkitGetAsEntry === 'function' ? it.webkitGetAsEntry() : null
      if (entry?.isDirectory) { dirs++; continue }
      const f = it.getAsFile()
      if (f) files.push(f)
    }
    if (dirs) setNotice(`Folders are not uploaded. Drop the WAV files themselves (${dirs} folder${dirs > 1 ? 's' : ''} ignored).`)
    if (files.length) addFiles(files)
  }
  useEffect(() => {
    const reset = (e: KeyboardEvent) => { if (e.key === 'Escape') setDragDepth(0) }
    const prevent = (e: DragEvent) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault() }
    window.addEventListener('keydown', reset)
    window.addEventListener('dragover', prevent); window.addEventListener('drop', prevent)
    return () => { window.removeEventListener('keydown', reset); window.removeEventListener('dragover', prevent); window.removeEventListener('drop', prevent) }
  }, [])

  // A recording that was deleted (here or on another device), or a signed-out browser, must fall silent.
  useEffect(() => {
    if (player.trackId && (g.load === 'connect' || (g.load === 'ready' && !g.byId.has(player.trackId)))) stop()
  }, [g.load, g.byId, player.trackId])
  useEffect(() => {
    if (g.load !== 'ready') return
    comeToFront()
    document.addEventListener('visibilitychange', comeToFront)
    window.addEventListener('pageshow', comeToFront)
    return () => { document.removeEventListener('visibilitychange', comeToFront); window.removeEventListener('pageshow', comeToFront) }
  }, [g.load])

  // Until the password sign-in is published, this browser is the only way in. Checked again whenever a sheet closes.
  const [noSignIn, setNoSignIn] = useState(false)
  useEffect(() => {
    if (backend().kind !== 'b2' || g.load !== 'ready' || sheet) return
    let stale = false
    void vaultMissing().then((m) => { if (!stale) setNoSignIn(m) })
    return () => { stale = true }
  }, [g.load, sheet])

  useEffect(() => {
    if (!connectedNote || g.load !== 'ready') return
    const id = setTimeout(() => setConnectedNote(false), 6000)
    return () => clearTimeout(id)
  }, [connectedNote, g.load])

  useEffect(() => { schedule() }, [g.load, sheet, all.length, noSignIn, connectedNote])

  const sheetTrack = sheet && 'trackId' in sheet ? g.byId.get(sheet.trackId) ?? null : null
  const count = all.length

  return (
    <div className={`page${dragDepth > 0 ? ' is-dragging' : ''}`}
      onDragEnter={(e) => { if (isFileDrag(e)) { e.preventDefault(); setDragDepth((d) => d + 1) } }}
      onDragOver={(e) => { if (isFileDrag(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy' } }}
      onDragLeave={(e) => { if (isFileDrag(e)) setDragDepth((d) => Math.max(0, d - 1)) }}
      onDrop={onDrop}>
      <div className="column" inert={sheet !== null}>
        <header className="top">
          <h1>{g.data?.appName ?? 'Audio Gallery'}</h1>
          {count > 0 && <span className="count-label">{count} {count === 1 ? 'recording' : 'recordings'}</span>}
          <input ref={pickerRef} type="file" multiple accept={ACCEPT_ATTRIBUTE} className="visually-hidden" tabIndex={-1} aria-hidden="true"
            onChange={(e) => { const fs = [...(e.target.files ?? [])]; e.target.value = ''; if (fs.length) addFiles(fs) }} />
          {g.load !== 'connect' && <button ref={addRef} type="button" className="add-btn surface press" aria-label="Add audio" onPointerDown={pressLight} onClick={() => pickerRef.current?.click()}>
            <span className="press-visual"><Icon name="plus" size={22} /></span>
          </button>}
        </header>
        {g.load !== 'connect' && <Toolbar query={query} onQuery={setQuery} sort={sort} onSort={setSort} filterCount={filterCount}
          onFilters={(el) => { invoker.current = el; setSheet({ kind: 'filters' }) }} />}
        {g.offline && <p className="offline" role="status">Offline. Showing the last loaded list. <button type="button" className="link" onClick={retryNow}>Retry</button></p>}
        {notice && <p className="notice" role="status">{notice} <button type="button" className="link" onClick={() => setNotice(null)}>OK</button></p>}
        {noSignIn && g.load === 'ready' && (
          <div className="notice">
            <p>Other devices can’t sign in yet. Set a password once, and any phone or computer can open your gallery with it.</p>
            <button type="button" className="btn small" onClick={(e) => { invoker.current = e.currentTarget; setSheet({ kind: 'devices', setPassword: true }) }}>Set a password</button>
          </div>
        )}
        {g.load !== 'connect' && <TransferTray onChooseFiles={() => pickerRef.current?.click()} />}

        <main className="list-area">
          {connectedNote && g.load !== 'connect' && <p className="notice" role="status">Signed in. This device now shows your gallery.</p>}
          {g.load === 'connect' && (
            <ConnectScreen onConnected={(c) => { (backend() as B2Backend).connect(c); setConnectedNote(true); resetEtag(); retryNow() }} />
          )}
          {g.load === 'loading' && <p className="placeholder" role="status">Loading your recordings…</p>}
          {g.load === 'error' && (
            <div className="state-box" role="alert">
              <h2>Can’t reach your gallery</h2>
              <p>{g.error} Your recordings are not lost; {backend().kind === 'b2' ? 'your storage just isn’t answering. Check the connection.' : 'the server just isn’t answering. Check that this device is connected to your private network.'}</p>
              <button type="button" className="btn primary" onClick={retryNow}>Retry</button>
            </div>
          )}
          {g.load === 'ready' && count === 0 && (
            <div className="state-box empty">
              <h2>{coarse ? 'Choose your first WAV' : 'Drop your first WAV here'}</h2>
              <p>Bounces are kept exactly as exported. A listening copy is made for your phone.</p>
              <button type="button" className="btn primary" onClick={() => pickerRef.current?.click()}>{coarse ? 'Choose audio' : 'Choose files'}</button>
            </div>
          )}
          {staged.length > 0 && !atTop && (
            <button type="button" className="new-pill surface" onClick={() => { setKnown(new Set(all.map((t) => t.id))); window.scrollTo({ top: 0, behavior: 'smooth' }) }}>
              {staged.length} new {staged.length === 1 ? 'recording' : 'recordings'}
            </button>
          )}
          {g.load === 'ready' && count > 0 && (
            <>
              {filtered && <p className="result-count" aria-live="polite">{results.length} of {count} {count === 1 ? 'recording' : 'recordings'}</p>}
              {filtered && results.length === 0 && (
                <div className="state-box">
                  <h2>No recordings match</h2>
                  <p>Try fewer words or loosen the filters.</p>
                  <button type="button" className="btn" onClick={() => { setQuery(''); setFilters(EMPTY_FILTERS) }}>Clear search and filters</button>
                </div>
              )}
              {currentOutside && (
                <ul className="list pinned" aria-label="Now playing (outside current filter)">
                  <TrackRow t={currentOutside} zone={zone} isCurrent playing={player.desiredPlaying} onPlay={onPlay} onMenu={onMenu} />
                </ul>
              )}
              <ul className="list" aria-label="Recordings">
                {visible.map((t) => (
                  <TrackRow key={t.id} t={t} zone={zone} isCurrent={player.trackId === t.id} playing={player.trackId === t.id && player.desiredPlaying}
                    onPlay={onPlay} onMenu={onMenu} />
                ))}
                {visible.length < results.length && (
                  <li ref={sentinel} className="more">
                    <button type="button" className="btn ghost" onClick={() => setLimit((l) => l + PAGE)}>Load more ({results.length - visible.length} left)</button>
                  </li>
                )}
              </ul>
            </>
          )}
        </main>
      </div>
      <div className="drop-hint" aria-hidden="true"><span>Drop WAV files to add them</span></div>
      <div className="transport-dock" inert={sheet !== null}><Transport zone={zone} /></div>
      <div className="visually-hidden" role="status" aria-live="polite">{status}</div>

      {sheet?.kind === 'menu' && sheetTrack && (
        <RowMenu t={sheetTrack} anchor={sheet.anchor} onClose={closeSheet}
          onComments={() => setSheet({ kind: 'comments', trackId: sheetTrack.id })}
          onEdit={() => setSheet({ kind: 'edit', trackId: sheetTrack.id })}
          onDelete={backend().deleteTrack ? () => setSheet({ kind: 'delete', trackId: sheetTrack.id }) : undefined} />
      )}
      {sheet?.kind === 'comments' && sheetTrack && <CommentsSheet t={sheetTrack} zone={zone} onClose={closeSheet} />}
      {sheet?.kind === 'edit' && sheetTrack && <EditSheet t={sheetTrack} zone={zone} onClose={closeSheet} />}
      {sheet?.kind === 'delete' && sheetTrack && (
        <DeleteSheet t={sheetTrack} onClose={closeSheet} onConfirm={async () => {
          if (player.trackId === sheetTrack.id) pause()
          await backend().deleteTrack!(sheetTrack.id)
          setSheet(null)
          setStatus(`Deleted ${sheetTrack.title}.`)
          await refresh()
        }} />
      )}
      {sheet?.kind === 'devices' && (
        <DevicesSheet setPassword={sheet.setPassword} onClose={closeSheet} onDisconnect={() => { stop(); (backend() as B2Backend).disconnect(); setSheet(null); resetEtag(); retryNow() }} />
      )}
      {sheet?.kind === 'filters' && (
        <FilterSheet filters={filters} onChange={setFilters} onClose={closeSheet} resultCount={results.length} formats={formats.length ? formats : ['wav']}
          onDevices={backend().kind === 'b2' ? () => setSheet({ kind: 'devices' }) : undefined} />
      )}
    </div>
  )
}
