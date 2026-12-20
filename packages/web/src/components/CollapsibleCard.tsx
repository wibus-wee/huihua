import type { ReactNode } from 'react'
import { useId, useState } from 'react'

interface CollapsibleCardProps {
  readonly className: string
  readonly header: ReactNode
  readonly children: ReactNode
  readonly bodyClassName?: string
  readonly defaultOpen?: boolean
}

export function CollapsibleCard({
  className,
  header,
  children,
  bodyClassName,
  defaultOpen = false,
}: CollapsibleCardProps) {
  const [open, setOpen] = useState(defaultOpen)
  const bodyId = useId()

  return (
    <div className={className}>
      <button
        type="button"
        className="card-head"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpen(prev => !prev)}
      >
        {header}
        <span className="chevron" aria-hidden="true">{open ? '▾' : '▸'}</span>
      </button>
      {open && (
        <div
          id={bodyId}
          className={bodyClassName !== undefined ? `card-body ${bodyClassName}` : 'card-body'}
        >
          {children}
        </div>
      )}
    </div>
  )
}
