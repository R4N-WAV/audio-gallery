import { useEffect, useRef, type ReactNode } from 'react'
import { schedule } from '../optics'

interface Props {
  label: string
  onClose: () => void
  children: ReactNode
  variant?: 'sheet' | 'menu'
  anchor?: DOMRect | null
  className?: string
}

/**
 * Native modal <dialog>: makes the background inert, traps focus, closes on Escape.
 * On wide screens a menu anchors next to its button; on phones it becomes a bottom action sheet.
 */
export function Sheet({ label, onClose, children, variant = 'sheet', anchor, className }: Props) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = ref.current!
    const scrollY = window.scrollY
    if (!d.open) d.showModal()
    document.documentElement.classList.add('modal-open')
    if (variant === 'menu' && anchor && matchMedia('(min-width: 640px)').matches) {
      const w = 240
      d.style.left = `${Math.max(12, Math.min(innerWidth - w - 12, anchor.right - w))}px`
      const below = anchor.bottom + 6
      d.style.top = below + 200 < innerHeight ? `${below}px` : `${Math.max(12, anchor.top - 6 - 170)}px`
      d.dataset.anchored = 'true'
    }
    schedule()
    return () => {
      document.documentElement.classList.remove('modal-open')
      if (d.open) d.close()
      window.scrollTo({ top: scrollY })
      schedule()
    }
  }, [anchor, variant])
  return (
    <dialog
      ref={ref}
      className={`sheet sheet-${variant} ${className ?? ''}`}
      aria-label={label}
      onCancel={(e) => { e.preventDefault(); onClose() }}
      onClick={(e) => { if (e.target === ref.current) onClose() }}
    >
      <div className="sheet-body">{children}</div>
    </dialog>
  )
}
