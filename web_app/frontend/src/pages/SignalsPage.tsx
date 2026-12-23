import { useCallback, useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { ModelPicker } from './TaxonomyPage'
import './TaxonomyPage.css'
import './SignalsPage.css'

const API = `http://${process.env.OTTO_NODE_ADDR}`
const POLL_MS = 3000

type OutputType = 'score' | 'note'

interface Signal {
  signal_id: string
  name: string
  prompt: string
  outputType: OutputType
  maxScore?: number
  model: string
  run: { status: 'running' | 'error'; done: number; total: number; error?: string } | null
}

interface ErrorRow {
  noteId: string
  sessionKey: string
  remark: string
}

interface SignalResult {
  signal_id: string
  note_id: string
  score?: number
  note?: string
  reason?: string
}

interface SignalsData {
  defaultModel: string
  signals: Signal[]
  errors: ErrorRow[]
  results: SignalResult[]
}

interface Draft {
  name: string
  prompt: string
  outputType: OutputType
  maxScore: number
  model: string
}

function SignalForm({ initial, onSave, onCancel }: {
  initial: Draft
  onSave: (d: Draft) => Promise<void>
  onCancel: () => void
}) {
  const [draft, setDraft] = useState(initial)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const set = (patch: Partial<Draft>) => setDraft(prev => ({ ...prev, ...patch }))

  const save = async () => {
    setSaving(true)
    setError(null)
    try {
      await onSave(draft)
    } catch (e: any) {
      setError(String(e.message ?? e))
      setSaving(false)
    }
  }

  return (
    <div className="tax-card sig-form">
      <label>Name</label>
      <input value={draft.name} placeholder="Rudeness" onChange={e => set({ name: e.target.value })} />

      <div className="sig-form-row">
        <div>
          <label>Output</label>
          <select value={draft.outputType} onChange={e => set({ outputType: e.target.value as OutputType })}>
            <option value="score">Score</option>
            <option value="note">Text note</option>
          </select>
        </div>
        {draft.outputType === 'score' && (
          <div>
            <label>From 0 to</label>
            <input type="number" min={1} max={100} value={draft.maxScore} onChange={e => set({ maxScore: Number(e.target.value) })} />
          </div>
        )}
      </div>

      <label>Model</label>
      <ModelPicker value={draft.model} onChange={model => set({ model })} />

      <label>Judge prompt</label>
      <textarea
        value={draft.prompt}
        placeholder="How rude or dismissive is the assistant toward the user? 0 = polite, 10 = insulting."
        onChange={e => set({ prompt: e.target.value })}
      />

      {error && <div className="tax-error">{error}</div>}
      <div className="sig-form-actions">
        <button onClick={onCancel}>Cancel</button>
        <button className="primary" onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
      </div>
    </div>
  )
}

function ResultCell({ signal, result }: { signal: Signal; result?: SignalResult }) {
  if (!result) return <span className="sig-reason">—</span>
  if (signal.outputType === 'note') return <>{result.note}</>
  return (
    <>
      <div className="sig-score">{result.score}/{signal.maxScore}</div>
      {result.reason && <div className="sig-reason">{result.reason}</div>}
    </>
  )
}

export function SignalsPage() {
  const { projectId, agentId } = useParams<{ projectId: string; agentId: string }>()
  const navigate = useNavigate()
  const [data, setData] = useState<SignalsData | null>(null)
  const [error, setError] = useState<string | null>(null)
  // null: no form open; 'new': creating; otherwise the id of the signal being edited.
  const [editing, setEditing] = useState<string | null>(null)

  const base = `${API}/projects/${projectId}/agents/${agentId}/signals`

  const load = useCallback(async () => {
    try {
      const res = await fetch(base)
      if (!res.ok) throw new Error((await res.json()).error ?? res.statusText)
      setData(await res.json())
    } catch (e: any) {
      setError(String(e.message ?? e))
    }
  }, [base])

  useEffect(() => { load() }, [load])

  const running = data?.signals.some(s => s.run?.status === 'running') ?? false
  useEffect(() => {
    if (!running) return
    const timer = setInterval(load, POLL_MS)
    return () => clearInterval(timer)
  }, [running, load])

  const request = async (url: string, method: string, body?: unknown) => {
    const res = await fetch(url, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    })
    if (!res.ok) throw new Error((await res.json()).error ?? res.statusText)
  }

  const save = async (draft: Draft) => {
    if (editing === 'new') await request(base, 'POST', draft)
    else await request(`${base}/${editing}`, 'PUT', draft)
    setEditing(null)
    await load()
  }

  const act = async (url: string, method: string) => {
    setError(null)
    try {
      await request(url, method)
    } catch (e: any) {
      setError(String(e.message ?? e))
    }
    await load()
  }

  const remove = (s: Signal) => {
    if (confirm(`Delete the signal "${s.name}" and its results?`)) act(`${base}/${s.signal_id}`, 'DELETE')
  }

  const draftFor = (s?: Signal): Draft => s
    ? { name: s.name, prompt: s.prompt, outputType: s.outputType, maxScore: s.maxScore ?? 10, model: s.model }
    : { name: '', prompt: '', outputType: 'score', maxScore: 10, model: data?.defaultModel ?? '' }

  return (
    <div className="tax-page">
      <button className="obs-back" onClick={() => navigate(`/projects/${projectId}/agents/${agentId}/observability`)}>&larr; Observability</button>
      <div className="tax-header">
        <h2>Signals</h2>
        {editing === null && data && <button className="tax-link" onClick={() => setEditing('new')}>+ New signal</button>}
      </div>
      <p className="tax-muted">
        An LLM judge reads each error note (context summary, flagged message, remark) and records a score or a note.
      </p>

      {error && <div className="tax-error">{error}</div>}
      {!data && !error && <div className="tax-muted">Loading…</div>}
      {editing === 'new' && <SignalForm initial={draftFor()} onSave={save} onCancel={() => setEditing(null)} />}

      {data && (
        <div className="sig-list">
          {data.signals.length === 0 && editing !== 'new' && <div className="tax-muted">No signals yet.</div>}
          {data.signals.map(s => editing === s.signal_id ? (
            <SignalForm key={s.signal_id} initial={draftFor(s)} onSave={save} onCancel={() => setEditing(null)} />
          ) : (
            <div key={s.signal_id} className="tax-card">
              <div className="sig-card-head">
                <h3>
                  {s.name}
                  <span className="tax-badge">{s.outputType === 'score' ? `score 0–${s.maxScore}` : 'note'}</span>
                </h3>
                <div className="sig-actions">
                  <button onClick={() => setEditing(s.signal_id)} disabled={s.run?.status === 'running'}>Edit</button>
                  <button className="danger" onClick={() => remove(s)} disabled={s.run?.status === 'running'}>Delete</button>
                  <button className="primary" onClick={() => act(`${base}/${s.signal_id}/run`, 'POST')} disabled={s.run?.status === 'running' || data.errors.length === 0}>
                    {s.run?.status === 'running' ? `Running ${s.run.done}/${s.run.total || '…'}` : 'Run'}
                  </button>
                </div>
              </div>
              <p className="tax-role">{s.model}</p>
              <p className="sig-prompt">{s.prompt}</p>
              {s.run?.status === 'error' && <div className="tax-error">Last run failed: {s.run.error}</div>}
            </div>
          ))}
        </div>
      )}

      {data && data.signals.length > 0 && (
        <>
          <h2>Results</h2>
          {data.errors.length === 0 ? (
            <div className="tax-muted">No error notes yet. Flag errors in the observability trace first.</div>
          ) : (
            <div className="sig-table-wrap">
              <table className="sig-table">
                <thead>
                  <tr>
                    <th>Error</th>
                    {data.signals.map(s => <th key={s.signal_id}>{s.name}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {data.errors.map(e => (
                    <tr key={e.noteId}>
                      <td className="sig-error">
                        <div>{e.remark}</div>
                        <div className="sig-reason">Session {e.sessionKey}</div>
                      </td>
                      {data.signals.map(s => (
                        <td key={s.signal_id}>
                          <ResultCell signal={s} result={data.results.find(r => r.signal_id === s.signal_id && r.note_id === e.noteId)} />
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  )
}
