import { useCallback, useEffect, useState } from 'react'
import { CircleAlert, Copy } from 'lucide-react'
import './SettingsPage.css'

type Status = 'stopped' | 'starting' | 'running'

interface McpServer {
  id: string
  label: string
  description: string
  status: Status
  urls: string[]
}

const API = `http://${process.env.OTTO_NODE_ADDR}/mcp-servers`

const BADGE: Record<Status, string> = {
  stopped: 'badge-outline',
  starting: 'badge-warning',
  running: 'badge-success',
}

export function SettingsPage() {
  const [servers, setServers] = useState<McpServer[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  // Toggles waiting for the backend; a start answers once the pod is ready
  const [busy, setBusy] = useState<Set<string>>(new Set())
  const [errors, setErrors] = useState<Record<string, string>>({})

  const load = useCallback(() =>
    fetch(API)
      .then(r => r.json())
      .then(data => {
        setServers(Array.isArray(data) ? data : [])
        setLoadError(false)
      })
      .catch(() => setLoadError(true))
      .finally(() => setLoading(false)), [])

  useEffect(() => { load() }, [load])

  // Follows pods started or stopped elsewhere (another tab, kubectl) while one is starting
  const anyStarting = servers.some(s => s.status === 'starting') || busy.size > 0
  useEffect(() => {
    if (!anyStarting) return
    const timer = setInterval(load, 2000)
    return () => clearInterval(timer)
  }, [anyStarting, load])

  async function toggle(server: McpServer) {
    const action = server.status === 'stopped' ? 'start' : 'stop'
    setBusy(prev => new Set(prev).add(server.id))
    setErrors(prev => ({ ...prev, [server.id]: '' }))
    setServers(prev => prev.map(s => s.id === server.id ? { ...s, status: action === 'start' ? 'starting' : 'stopped' } : s))
    try {
      const res = await fetch(`${API}/${server.id}/${action}`, { method: 'POST' })
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        setErrors(prev => ({ ...prev, [server.id]: body.error ?? `${action} failed (${res.status})` }))
      }
    } catch {
      setErrors(prev => ({ ...prev, [server.id]: `The backend on ${process.env.OTTO_NODE_ADDR} is not reachable.` }))
    } finally {
      setBusy(prev => {
        const next = new Set(prev)
        next.delete(server.id)
        return next
      })
      load()
    }
  }

  return (
    <div className="page">
      <header className="page-header">
        <div className="page-header-row">
          <div className="page-heading">
            <h1 className="page-title">Settings</h1>
            <p className="page-subtitle">
              MCP servers run as pods in the cluster, shared by every project. Turn one on, then
              give its URL to an agent's MCP servers.
            </p>
          </div>
        </div>
      </header>

      {loading && (
        <p className="page-status" role="status">
          <span className="spinner" aria-hidden="true" />
          Loading MCP servers…
        </p>
      )}

      {loadError && (
        <div className="callout callout-danger" role="alert">
          <CircleAlert aria-hidden="true" />
          <span>
            <strong>Couldn't load the MCP servers.</strong> The backend on {process.env.OTTO_NODE_ADDR} may be down.
          </span>
        </div>
      )}

      {servers.length > 0 && (
        <section className="page-section" aria-labelledby="mcp-servers-title">
          <div className="section-header">
            <h2 id="mcp-servers-title" className="section-title">MCP servers</h2>
          </div>
          <div className="card-grid sp-grid">
            {servers.map(server => (
              <article key={server.id} className="card sp-card">
                <div className="sp-card-head">
                  <span className="sp-card-name">{server.label}</span>
                  <span className={`badge ${BADGE[server.status]}`}>
                    {server.status === 'starting' && <span className="spinner spinner-sm" aria-hidden="true" />}
                    {server.status}
                  </span>
                  <label className="switch sp-switch">
                    <input
                      type="checkbox"
                      checked={server.status !== 'stopped'}
                      disabled={busy.has(server.id)}
                      onChange={() => toggle(server)}
                      aria-label={`${server.status === 'stopped' ? 'Start' : 'Stop'} ${server.label}`}
                    />
                    <span className="switch-track" aria-hidden="true" />
                  </label>
                </div>
                <p className="sp-card-desc">{server.description}</p>
                <ul className="sp-urls">
                  {server.urls.map(url => (
                    <li key={url} className="sp-url">
                      <code className="sp-url-text">{url}</code>
                      <button
                        type="button"
                        className="btn btn-ghost btn-icon btn-sm"
                        onClick={() => navigator.clipboard?.writeText(url)}
                        title="Copy URL"
                        aria-label={`Copy ${url}`}
                      >
                        <Copy aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
                {errors[server.id] && (
                  <div className="callout callout-danger sp-error" role="alert">
                    <CircleAlert aria-hidden="true" />
                    <span>{errors[server.id]}</span>
                  </div>
                )}
              </article>
            ))}
          </div>
        </section>
      )}
    </div>
  )
}
