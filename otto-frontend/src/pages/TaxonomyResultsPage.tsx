import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import './TaxonomyPage.css'
import './SignalsPage.css'

const API = `http://${process.env.OTTO_NODE_ADDR}`
const POLL_MS = 3000

interface Example {
  noteId: string
  sessionKey: string
  entryId: string
  remark: string
  message: string
  summary: string | null
  signals: { name: string; maxScore: number | null; score: number | null; note: string | null; reason: string | null }[]
}

interface CategoryResult {
  id: string
  name: string
  definition: string
  examples: Example[]
}

interface TaxonomyResult {
  status: 'idle' | 'running' | 'error'
  error: string | null
  categories: CategoryResult[]
  unassigned: Example[]
}

function ExampleCard({ example }: { example: Example }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="tax-example">
      <div className="tax-example-remark">{example.remark}</div>
      <div className="tax-example-meta">Session {example.sessionKey}</div>
      {example.signals.length > 0 && (
        <div className="sig-chips">
          {example.signals.map(sig => (
            <span key={sig.name} className="sig-chip" title={sig.reason ?? sig.note ?? ''}>
              {sig.name}: {sig.score !== null ? `${sig.score}/${sig.maxScore}` : sig.note}
            </span>
          ))}
        </div>
      )}
      <button className="tax-link" onClick={() => setOpen(v => !v)}>{open ? 'Hide' : 'Show'} details</button>
      {open && (
        <>
          {example.summary && <><label className="tax-example-meta">Context summary</label><pre>{example.summary}</pre></>}
          <label className="tax-example-meta">Flagged message</label>
          <pre>{example.message}</pre>
        </>
      )}
    </div>
  )
}

export function TaxonomyResultsPage() {
  const { projectId, agentId } = useParams<{ projectId: string; agentId: string }>()
  const navigate = useNavigate()
  const [result, setResult] = useState<TaxonomyResult | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!agentId) return
    let timer: ReturnType<typeof setTimeout> | undefined
    let cancelled = false
    const load = async () => {
      try {
        const res = await fetch(`${API}/projects/${projectId}/agents/${agentId}/taxonomy`)
        if (!res.ok) throw new Error((await res.json()).error ?? res.statusText)
        const data = await res.json() as TaxonomyResult
        if (cancelled) return
        setResult(data)
        if (data.status === 'running') timer = setTimeout(load, POLL_MS)
      } catch (e: any) {
        if (!cancelled) setError(String(e.message ?? e))
      }
    }
    load()
    return () => { cancelled = true; clearTimeout(timer) }
  }, [agentId])

  return (
    <div className="tax-page">
      <button className="obs-back" onClick={() => navigate(`/projects/${projectId}/observability/${agentId}/taxonomy`)}>&larr; Taxonomy pipeline</button>
      <h2>Error categories</h2>

      {error && <div className="tax-error">{error}</div>}
      {!result && !error && <div className="tax-muted">Loading…</div>}
      {result?.status === 'running' && <div className="tax-muted">Building the taxonomy… this page refreshes on its own.</div>}
      {result?.status === 'error' && <div className="tax-error">Last run failed: {result.error}</div>}
      {result && result.status !== 'running' && result.categories.length === 0 && (
        <div className="tax-muted">No categories yet. Run "Build taxonomy" first.</div>
      )}

      {result?.categories.map(c => (
        <section key={c.id} className="tax-category">
          <h3>{c.name}<span className="tax-count">{c.examples.length} error{c.examples.length === 1 ? '' : 's'}</span></h3>
          <p className="tax-definition">{c.definition}</p>
          {c.examples.map(ex => <ExampleCard key={ex.noteId} example={ex} />)}
        </section>
      ))}

      {result && result.unassigned.length > 0 && (
        <section className="tax-category">
          <h3>Unassigned<span className="tax-count">{result.unassigned.length}</span></h3>
          <p className="tax-definition">Errors no category fits, or not classified yet.</p>
          {result.unassigned.map(ex => <ExampleCard key={ex.noteId} example={ex} />)}
        </section>
      )}
    </div>
  )
}
