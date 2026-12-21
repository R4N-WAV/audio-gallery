import { KINDS, type Kind } from '../../shared/dto'
import { EMPTY_FILTERS, activeFilterCount, type Filters, type PrepFilter } from '../../shared/sort'
import { Sheet } from './Sheet'
import { Icon } from './Glyph'
import { opaquePreferred, setOpticsPreference } from '../optics'
import { setGenericLockScreen, usePlayer } from '../player'
import { useState } from 'react'

export const KIND_LABEL: Record<Kind, string> = { unclassified: 'Unclassified', beat: 'Beat', demo: 'Demo', other: 'Other' }
const PREP: { key: PrepFilter; label: string }[] = [{ key: 'ready', label: 'Ready' }, { key: 'processing', label: 'Preparing' }, { key: 'failed', label: 'Needs attention' }]

interface Props { filters: Filters; onChange: (f: Filters) => void; onClose: () => void; resultCount: number; formats: string[]; onDevices?: () => void }

function toggle<T>(list: T[], v: T): T[] { return list.includes(v) ? list.filter((x) => x !== v) : [...list, v] }
const num = (s: string) => (s.trim() === '' || !Number.isFinite(Number(s)) ? null : Math.max(0, Number(s)))

export function FilterSheet({ filters: f, onChange, onClose, resultCount, formats, onDevices }: Props) {
  const [opaque, setOpaque] = useState(opaquePreferred())
  const { genericLockScreen } = usePlayer()
  const count = activeFilterCount(f)
  return (
    <Sheet label="Filters" onClose={onClose}>
      <header className="sheet-head">
        <h2>Filters</h2>
        <button type="button" className="icon-btn" aria-label="Close filters" onClick={onClose}><Icon name="close" /></button>
      </header>
      <div className="sheet-scroll">
        <fieldset>
          <legend>Type</legend>
          <div className="chips">
            {KINDS.map((k) => (
              <label key={k} className="chip"><input type="checkbox" checked={f.kinds.includes(k)} onChange={() => onChange({ ...f, kinds: toggle(f.kinds, k) })} />{KIND_LABEL[k]}</label>
            ))}
          </div>
          {f.kinds.length > 0 && <button type="button" className="link" onClick={() => onChange({ ...f, kinds: [] })}>Clear type</button>}
        </fieldset>
        <fieldset>
          <legend>Date</legend>
          <div className="pair">
            <label>From<input type="date" value={f.dateFrom ?? ''} onChange={(e) => onChange({ ...f, dateFrom: e.target.value || null })} /></label>
            <label>To<input type="date" value={f.dateTo ?? ''} onChange={(e) => onChange({ ...f, dateTo: e.target.value || null })} /></label>
          </div>
          {(f.dateFrom || f.dateTo) && <button type="button" className="link" onClick={() => onChange({ ...f, dateFrom: null, dateTo: null })}>Clear dates</button>}
        </fieldset>
        <fieldset>
          <legend>Length in minutes</legend>
          <div className="pair">
            <label>At least<input type="number" inputMode="decimal" min="0" step="0.5" value={f.minSeconds != null ? f.minSeconds / 60 : ''}
              onChange={(e) => { const v = num(e.target.value); onChange({ ...f, minSeconds: v == null ? null : Math.round(v * 60) }) }} /></label>
            <label>At most<input type="number" inputMode="decimal" min="0" step="0.5" value={f.maxSeconds != null ? f.maxSeconds / 60 : ''}
              onChange={(e) => { const v = num(e.target.value); onChange({ ...f, maxSeconds: v == null ? null : Math.round(v * 60) }) }} /></label>
          </div>
          {(f.minSeconds != null || f.maxSeconds != null) && <button type="button" className="link" onClick={() => onChange({ ...f, minSeconds: null, maxSeconds: null })}>Clear length</button>}
        </fieldset>
        <fieldset>
          <legend>Comments</legend>
          <div className="chips">
            {(['any', 'with', 'without'] as const).map((c) => (
              <label key={c} className="chip"><input type="radio" name="comments" checked={f.comments === c} onChange={() => onChange({ ...f, comments: c })} />
                {c === 'any' ? 'Any' : c === 'with' ? 'With comments' : 'Without comments'}</label>
            ))}
          </div>
        </fieldset>
        <fieldset>
          <legend>Status</legend>
          <div className="chips">
            {PREP.map((p) => (
              <label key={p.key} className="chip"><input type="checkbox" checked={f.prep.includes(p.key)} onChange={() => onChange({ ...f, prep: toggle(f.prep, p.key) })} />{p.label}</label>
            ))}
          </div>
        </fieldset>
        <fieldset>
          <legend>Source format</legend>
          <div className="chips">
            {formats.map((fm) => (
              <label key={fm} className="chip"><input type="checkbox" checked={f.formats.includes(fm)} onChange={() => onChange({ ...f, formats: toggle(f.formats, fm) })} />{fm.toUpperCase()}</label>
            ))}
          </div>
        </fieldset>
        <fieldset className="settings">
          <legend>Display</legend>
          <label className="switch"><input type="checkbox" checked={opaque} onChange={(e) => { setOpaque(e.target.checked); setOpticsPreference(e.target.checked) }} />Opaque controls (no glass effect)</label>
          <label className="switch"><input type="checkbox" checked={genericLockScreen} onChange={(e) => setGenericLockScreen(e.target.checked)} />Hide song titles on the lock screen</label>
          {onDevices && <button type="button" className="btn ghost" onClick={onDevices}>Devices: connect your phone</button>}
        </fieldset>
      </div>
      <footer className="sheet-foot">
        <button type="button" className="btn ghost" disabled={count === 0} onClick={() => onChange(EMPTY_FILTERS)}>Reset all</button>
        <button type="button" className="btn primary" onClick={onClose}>Show {resultCount} {resultCount === 1 ? 'recording' : 'recordings'}</button>
      </footer>
    </Sheet>
  )
}
