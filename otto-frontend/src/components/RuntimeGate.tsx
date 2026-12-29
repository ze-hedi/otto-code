import { useEffect, useState } from 'react'
import { Outlet, useParams } from 'react-router-dom'
import { CircleAlert } from 'lucide-react'

// "projectId:role" of the pods that answered ready, so moving between their pages doesn't wait again
const ready = new Set<string>()

// Starts the project's pod for `role` (created if missing) and shows the pages behind it once it is
// ready: main for chat and workflows, eval for observability.
export function RuntimeGate({ role }: { role: 'main' | 'eval' }) {
  const { projectId = '' } = useParams()
  const key = `${projectId}:${role}`
  const [status, setStatus] = useState<'starting' | 'running' | 'error'>(ready.has(key) ? 'running' : 'starting')
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (ready.has(key)) { setStatus('running'); return }
    let cancelled = false
    setStatus('starting')
    // The backend answers once the pod is ready (up to 2 min)
    fetch(`http://${process.env.OTTO_NODE_ADDR}/projects/${projectId}/runtime/start?role=${role}`, { method: 'POST' })
      .then(async res => {
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`)
        ready.add(key)
        if (!cancelled) setStatus('running')
      })
      .catch(err => {
        if (cancelled) return
        setError(err.message)
        setStatus('error')
      })
    return () => { cancelled = true }
  }, [key, projectId, role, attempt])

  const what = role === 'eval' ? 'observability runtime' : 'project runtime'

  if (status === 'running') return <Outlet />

  if (status === 'error') {
    return (
      <div className="page">
        <div className="callout callout-danger" role="alert">
          <CircleAlert aria-hidden="true" />
          <span>
            <strong>Couldn't start the {what}.</strong> {error}
          </span>
        </div>
        <button type="button" className="btn" onClick={() => setAttempt(a => a + 1)}>Retry</button>
      </div>
    )
  }

  return (
    <div className="page">
      <p className="page-status" role="status">
        <span className="spinner" aria-hidden="true" />
        Starting the {what}…
      </p>
    </div>
  )
}
