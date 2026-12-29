import { Link } from 'react-router-dom'
import { ChevronRight } from 'lucide-react'

export interface Crumb {
  label: string
  // Items with a target are links; the item without one is the current page.
  to?: string
}

export function Breadcrumbs({ items }: { items: Crumb[] }) {
  return (
    <nav className="breadcrumbs" aria-label="Breadcrumb">
      <ol>
        {items.map((item, i) => (
          <li key={`${i}-${item.label}`}>
            {i > 0 && <ChevronRight className="breadcrumbs-sep" aria-hidden="true" />}
            {item.to ? (
              <Link to={item.to} className="breadcrumbs-link" title={item.label}>
                {item.label}
              </Link>
            ) : (
              <span className="breadcrumbs-current" aria-current="page" title={item.label}>
                {item.label}
              </span>
            )}
          </li>
        ))}
      </ol>
    </nav>
  )
}
