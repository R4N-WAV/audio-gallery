import { useRef } from 'react'
import { SORTS, type SortKey } from '../../shared/sort'
import { Icon } from './Glyph'
import { useOptical } from '../optics'

interface Props {
  query: string
  onQuery: (q: string) => void
  sort: SortKey
  onSort: (s: SortKey) => void
  filterCount: number
  onFilters: (anchor: HTMLElement) => void
}

export function Toolbar({ query, onQuery, sort, onSort, filterCount, onFilters }: Props) {
  const searchRef = useRef<HTMLLabelElement>(null)
  const sortRef = useRef<HTMLLabelElement>(null)
  const filterRef = useRef<HTMLButtonElement>(null)
  useOptical(searchRef, { shape: 'capsule' })
  useOptical(sortRef, { shape: 'capsule' })
  useOptical(filterRef, { shape: 'capsule' })
  return (
    <div className="toolbar" role="search">
      <label className="search surface" ref={searchRef}>
        <Icon name="search" size={18} />
        <span className="visually-hidden">Search titles and file names</span>
        <input type="search" value={query} placeholder="Search" autoComplete="off" spellCheck={false} enterKeyHint="search"
          onChange={(e) => onQuery(e.target.value)} />
        {query && <button type="button" className="clear" aria-label="Clear search" onClick={() => onQuery('')}><Icon name="close" size={16} /></button>}
      </label>
      <div className="toolbar-row">
        <label className="select surface" ref={sortRef}>
          <span className="visually-hidden">Sort</span>
          <select value={sort} onChange={(e) => onSort(e.target.value as SortKey)}>
            {SORTS.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
          </select>
          <Icon name="chevron" size={16} />
        </label>
        <button type="button" className="filter-btn surface" ref={filterRef} aria-haspopup="dialog" onClick={(e) => onFilters(e.currentTarget)}>
          <Icon name="filter" size={18} />
          <span>Filters</span>
          {filterCount > 0 && <span className="badge" aria-label={`${filterCount} active`}>{filterCount}</span>}
        </button>
      </div>
    </div>
  )
}
