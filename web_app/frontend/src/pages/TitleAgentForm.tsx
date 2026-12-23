import { useState, useEffect } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { AgentFormContent } from '../components/AgentFormContent'
import type { AgentFormData } from '../components/AgentFormContent'
import './CreateAgentForm.css'

const API = `http://${process.env.OTTO_NODE_ADDR}`

/** Edits the hardcoded title agent (observability_tool/title_agent.ts); overrides live in Mongo. */
export function TitleAgentForm() {
  const { projectId, agentId } = useParams<{ projectId: string; agentId: string }>()
  const navigate = useNavigate()
  const [initialData, setInitialData] = useState<AgentFormData | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    fetch(`${API}/agents/title-agent`)
      .then(r => r.ok ? r.json() : null)
      .then(config => {
        if (config) setInitialData(config)
        setLoading(false)
      })
      .catch(() => setLoading(false))
  }, [])

  const back = () => navigate(`/projects/${projectId}/agents/${agentId}/observability`)

  if (loading) return <div className="form-container"><p>Loading...</p></div>
  if (!initialData) return <div className="form-container"><p>Could not load the title agent.</p></div>

  return (
    <div className="form-container">
      <div className="form-header">
        <button
          type="button"
          className="form-back-link"
          onClick={back}
          style={{ background: 'none', border: 'none', cursor: 'pointer', fontFamily: 'inherit' }}
        >
          &larr; Back to Observability
        </button>
        <h1>Edit Title Agent</h1>
        <p className="form-subtitle">Names sessions from their first user and assistant messages</p>
      </div>

      <AgentFormContent
        initialData={initialData}
        submitUrl={`${API}/agents/title-agent`}
        minimal
        onSuccess={back}
        onCancel={back}
      />
    </div>
  )
}
