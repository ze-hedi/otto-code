import { useState, useEffect } from 'react'
import type { ReactNode } from 'react'
import './VersionsPopup.css'

export type ConfigOp =
  | { op: 'set'; path: string[]; value: unknown }
  | { op: 'unset'; path: string[] }
  | { op: 'text'; path: string[]; patch: string }

export interface Version {
  version_id: string
  parent_id: string | null
  number: number
  kind: 'snapshot' | 'delta'
  ops?: ConfigOp[]
  message?: string
  created_at: string
}

export type Config = Record<string, unknown>

/** One row of the tree: a version and how far its branch is indented. */
interface Row {
  version: Version
  level: number
}

/** The old and new config of an expanded version, fetched on demand. */
export interface Details {
  before: Config | null
  after: Config
}

type DiffLine = { kind: 'same' | 'add' | 'del'; text: string }

function timeAgo(date: string): string {
  const seconds = Math.floor((Date.now() - new Date(date).getTime()) / 1000)
  if (seconds < 60) return 'just now'
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  return `${Math.floor(hours / 24)}d ago`
}

/** Depth-first order: a version's first child continues its line; later children are branches,
 *  indented and listed after that line. */
function flattenTree(versions: Version[]): Row[] {
  const ids = new Set(versions.map(v => v.version_id))
  const children = new Map<string, Version[]>()
  for (const v of versions) {
    if (v.parent_id && ids.has(v.parent_id)) {
      children.set(v.parent_id, [...(children.get(v.parent_id) ?? []), v])
    }
  }
  const rows: Row[] = []
  const visit = (v: Version, level: number) => {
    rows.push({ version: v, level })
    const kids = children.get(v.version_id) ?? []
    if (kids[0]) visit(kids[0], level)
    kids.slice(1).forEach(k => visit(k, level + 1))
  }
  // Roots: the first version, or one whose parent belongs to another owner (a clone)
  versions.filter(v => !v.parent_id || !ids.has(v.parent_id)).forEach(v => visit(v, 0))
  return rows
}

export function getAt(config: Config | null, path: string[]): unknown {
  return path.reduce<unknown>((obj, key) => (obj && typeof obj === 'object' ? (obj as Config)[key] : undefined), config)
}

function formatValue(value: unknown): string {
  if (value === undefined) return '—'
  return typeof value === 'string' ? value : JSON.stringify(value)
}

/** Line diff via longest common subsequence. */
function diffLines(before: string, after: string): DiffLine[] {
  const a = before.split('\n')
  const b = after.split('\n')
  const lcs = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0))
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1])
    }
  }
  const lines: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      lines.push({ kind: 'same', text: a[i++] })
      j++
    } else if (i < a.length && (j === b.length || lcs[i + 1][j] >= lcs[i][j + 1])) {
      lines.push({ kind: 'del', text: a[i++] })
    } else {
      lines.push({ kind: 'add', text: b[j++] })
    }
  }
  return lines
}

/** Keeps changed lines and two lines of context around them. */
function withContext(lines: DiffLine[]): (DiffLine | null)[] {
  const keep = lines.map((_, i) =>
    lines.slice(Math.max(0, i - 2), i + 3).some(l => l.kind !== 'same'))
  const out: (DiffLine | null)[] = []
  lines.forEach((l, i) => {
    if (keep[i]) out.push(l)
    else if (out.length > 0 && out[out.length - 1] !== null) out.push(null)
  })
  return out
}

export function OpDetails({ op, details }: { op: ConfigOp; details: Details }) {
  const before = getAt(details.before, op.path)
  const after = getAt(details.after, op.path)
  if (typeof before === 'string' && typeof after === 'string' && (before + after).includes('\n')) {
    return (
      <pre className="version-text-diff">
        {withContext(diffLines(before, after)).map((l, i) =>
          l === null
            ? <span key={i} className="diff-gap">…</span>
            : <span key={i} className={`diff-${l.kind}`}>{l.kind === 'add' ? '+ ' : l.kind === 'del' ? '- ' : '  '}{l.text}</span>
        )}
      </pre>
    )
  }
  return (
    <div className="version-value-change">
      <span className="diff-del">{formatValue(before)}</span>
      <span className="version-arrow">→</span>
      <span className="diff-add">{formatValue(after)}</span>
    </div>
  )
}

/** One op: its path, then what changed. */
export function OpRow({ op, details }: { op: ConfigOp; details: Details }) {
  return (
    <div className="version-op">
      <span className="version-op-path">{op.path.join('.')}</span>
      <OpDetails op={op} details={details} />
    </div>
  )
}

/** The version tree of one document (agent, workflow...): what changed in each edit, with view and restore.
 *  `baseUrl` is the document's URL; the versions live under `${baseUrl}/versions`. */
export function VersionsPopup({ title, baseUrl, onClose, onRestored, renderDetails }: {
  title: string
  baseUrl: string
  onClose: () => void
  onRestored: (doc: unknown) => void
  /** How an expanded version shows its changes; by default, one before → after line per op. */
  renderDetails?: (version: Version, details: Details) => ReactNode
}) {
  const [versions, setVersions] = useState<Version[]>([])
  const [headId, setHeadId] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<string | null>(null)
  const [details, setDetails] = useState<Record<string, Details>>({})
  const [showConfig, setShowConfig] = useState(false)
  const [restoring, setRestoring] = useState(false)

  const load = async () => {
    setLoading(true)
    try {
      const res = await fetch(`${baseUrl}/versions`)
      const body = await res.json()
      if (!res.ok) throw new Error(body.error ?? `Failed to load versions (${res.status})`)
      setVersions(body.versions)
      setHeadId(body.head_version_id)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
    setLoading(false)
  }

  useEffect(() => { load() }, [baseUrl])

  const fetchConfig = async (versionId: string): Promise<Config> => {
    const res = await fetch(`${baseUrl}/versions/${versionId}`)
    const body = await res.json()
    if (!res.ok) throw new Error(body.error ?? `Failed to load version (${res.status})`)
    return body.config
  }

  const toggle = async (v: Version) => {
    setShowConfig(false)
    if (expanded === v.version_id) {
      setExpanded(null)
      return
    }
    setExpanded(v.version_id)
    if (details[v.version_id]) return
    try {
      // A clone's parent belongs to another owner, so its "before" is not fetched
      const parentHere = versions.some(p => p.version_id === v.parent_id)
      const [after, before] = await Promise.all([
        fetchConfig(v.version_id),
        parentHere ? fetchConfig(v.parent_id!) : Promise.resolve(null),
      ])
      setDetails(prev => ({ ...prev, [v.version_id]: { before, after } }))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const restore = async (v: Version) => {
    if (!confirm(`Restore v${v.number}? The current version stays in the history.`)) return
    setRestoring(true)
    try {
      const res = await fetch(`${baseUrl}/versions/${v.version_id}/restore`, { method: 'POST' })
      const body = await res.json()
      if (!res.ok) throw new Error(body.error ?? `Restore failed (${res.status})`)
      onRestored(body)
      setHeadId(v.version_id)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
    setRestoring(false)
  }

  const rows = flattenTree(versions)

  return (
    <>
      <div className="popup-backdrop" onClick={onClose} />
      <div className="popup-modal versions-modal">
        <div className="popup-header">
          <h3>Versions · {title}</h3>
          <button className="popup-close" onClick={onClose}>&times;</button>
        </div>
        <div className="popup-body">
          {error && <div className="clone-error">{error}</div>}
          {loading && <div className="popup-loading">Loading versions...</div>}

          {rows.map(({ version: v, level }) => {
            const isHead = v.version_id === headId
            const isOpen = expanded === v.version_id
            const d = details[v.version_id]
            const fromOtherOwner = !!v.parent_id && !versions.some(p => p.version_id === v.parent_id)
            return (
              <div key={v.version_id} className="version-row-wrap" style={{ marginLeft: level * 22 }}>
                <div className={`version-row${isHead ? ' head' : ''}${isOpen ? ' open' : ''}`} onClick={() => toggle(v)}>
                  <div className="version-row-top">
                    <span className="version-number">v{v.number}</span>
                    {isHead && <span className="version-badge">current</span>}
                    {level > 0 && v.parent_id && (
                      <span className="version-branch" title="Branched after a restore">
                        ↳ from v{versions.find(p => p.version_id === v.parent_id)?.number}
                      </span>
                    )}
                    <span className="version-time">{timeAgo(v.created_at)}</span>
                  </div>
                  {v.message && <span className="version-message">{v.message}</span>}
                  <div className="version-paths">
                    {v.ops
                      ? v.ops.map((op, i) => (
                          <span key={i} className={`version-path op-${op.op}`}>{op.path.join('.')}</span>
                        ))
                      : <span className="version-path">{fromOtherOwner ? 'cloned' : 'created'}</span>}
                  </div>
                </div>

                {isOpen && (
                  <div className="version-details">
                    {!d && <div className="popup-loading">Loading...</div>}
                    {d && v.ops && (renderDetails
                      ? renderDetails(v, d)
                      : v.ops.map((op, i) => <OpRow key={i} op={op} details={d} />))}
                    {d && showConfig && (
                      <pre className="version-config">{JSON.stringify(d.after, null, 2)}</pre>
                    )}
                    {d && (
                      <div className="version-actions">
                        <button className="clone-open-btn" onClick={() => setShowConfig(s => !s)}>
                          {showConfig ? 'Hide config' : 'View full config'}
                        </button>
                        {!isHead && (
                          <button className="clone-btn" disabled={restoring} onClick={() => restore(v)}>
                            {restoring ? 'Restoring...' : 'Restore'}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </div>
    </>
  )
}
