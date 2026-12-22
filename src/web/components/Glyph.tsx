/** 22×26 folded-page outline with a small waveform stroke. Present in every state. */
export function Glyph({ state, className = '' }: { state?: 'idle' | 'current' | 'pending' | 'failed'; className?: string }) {
  return (
    <svg className={`glyph glyph-${state ?? 'idle'} ${className}`} width="22" height="26" viewBox="0 0 22 26" aria-hidden="true" focusable="false">
      <path d="M3.5 1.5h10l5 5v16a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-19a2 2 0 0 1 2-2Z" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" />
      <path d="M13.5 1.5v5h5" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" />
      <path d="M5.5 16.5h1.6l1.2-3.2 1.7 6 1.6-8.3 1.5 7 1.2-2.6h2.2" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

export function Icon({ name, size = 20 }: { name: 'plus' | 'more' | 'play' | 'pause' | 'prev' | 'next' | 'search' | 'filter' | 'close' | 'chevron'; size?: number }) {
  const p: Record<string, React.ReactNode> = {
    plus: <path d="M10 4v12M4 10h12" />,
    more: <><circle cx="4.5" cy="10" r="1.4" fill="currentColor" stroke="none" /><circle cx="10" cy="10" r="1.4" fill="currentColor" stroke="none" /><circle cx="15.5" cy="10" r="1.4" fill="currentColor" stroke="none" /></>,
    play: <path d="M6.5 4.2v11.6L16 10Z" fill="currentColor" />,
    pause: <><rect x="5.5" y="4.5" width="3" height="11" rx="0.8" fill="currentColor" stroke="none" /><rect x="11.5" y="4.5" width="3" height="11" rx="0.8" fill="currentColor" stroke="none" /></>,
    prev: <><path d="M15 4.8v10.4L7.5 10Z" fill="currentColor" /><path d="M5 4.5v11" /></>,
    next: <><path d="M5 4.8v10.4L12.5 10Z" fill="currentColor" /><path d="M15 4.5v11" /></>,
    search: <><circle cx="8.6" cy="8.6" r="5" /><path d="m12.4 12.4 4 4" /></>,
    filter: <path d="M3.5 5.5h13M6 10h8M8.5 14.5h3" />,
    close: <path d="m5 5 10 10M15 5 5 15" />,
    chevron: <path d="m6 8 4 4 4-4" />,
  }
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      {p[name]}
    </svg>
  )
}
