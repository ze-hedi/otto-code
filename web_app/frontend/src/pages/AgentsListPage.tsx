import { useState, useEffect } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import './AgentsListPage.css'
import { AgentVersionsPopup } from '../components/AgentVersionsPopup'

interface AgentDoc {
  agent_id: string
  status: 'active' | 'stopped'
  created_at: string
  updated_at: string
  config: {
    name?: string
    description?: string
    model: string
    builtInTools?: string[]
    thinkingLevel?: string
    playground?: string
    mcpServers?: Record<string, string>
    subAgents?: Record<string, unknown>
  }
}

interface ProjectDoc {
  project_id: string
  name: string
  path: string
}

/** The agents of one playground, offered in the clone popup. */
interface CloneGroup {
  path: string
  title: string
  agents: AgentDoc[]
}

interface SessionInfo {
  filename: string
  sessionKey: string
  title?: string | null
  sessionId: string | null
  createdAt: string | null
  sizeBytes: number
  versionNumber: number | null
  versionIsCurrent: boolean
}

function timeAgo(date: string): string {
  const seconds = Math.floor((Date.now() - new Date(date).getTime()) / 1000)
  if (seconds < 60) return 'just now'
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  return `${days}d ago`
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const kb = bytes / 1024
  if (kb < 1024) return `${kb.toFixed(1)} KB`
  return `${(kb / 1024).toFixed(1)} MB`
}

export function AgentsListPage() {
  const { projectId } = useParams<{ projectId: string }>()
  const [agents, setAgents] = useState<AgentDoc[]>([])
  const [project, setProject] = useState<ProjectDoc | null>(null)
  const [loading, setLoading] = useState(true)
  const [popup, setPopup] = useState<{ agent: AgentDoc; agentId: string; agentName: string } | null>(null)
  const [popupMode, setPopupMode] = useState<'choose' | 'sessions'>('choose')
  const [sessions, setSessions] = useState<SessionInfo[]>([])
  const [sessionsLoading, setSessionsLoading] = useState(false)
  const [busySessions, setBusySessions] = useState<string[]>([])
  const [cloneOpen, setCloneOpen] = useState(false)
  const [cloneGroups, setCloneGroups] = useState<CloneGroup[]>([])
  const [cloneLoading, setCloneLoading] = useState(false)
  const [cloningId, setCloningId] = useState<string | null>(null)
  const [cloneError, setCloneError] = useState<string | null>(null)
  const [titling, setTitling] = useState<{ done: number; total: number } | null>(null)
  const [versionsOf, setVersionsOf] = useState<AgentDoc | null>(null)
  const navigate = useNavigate()

  useEffect(() => {
    const loadData = async () => {
      try {
        // Load project info to get playground path
        const projectsRes = await fetch(`http://${process.env.OTTO_NODE_ADDR}/projects`)
        const projects: ProjectDoc[] = projectsRes.ok ? await projectsRes.json() : []
        const found = projects.find(p => p.project_id === projectId) ?? null
        setProject(found)

        // Load agents filtered by playground
        const url = found
          ? `http://${process.env.OTTO_NODE_ADDR}/projects/${projectId}/agents?playground=${encodeURIComponent(found.path)}`
          : `http://${process.env.OTTO_NODE_ADDR}/projects/${projectId}/agents`
        const agentsRes = await fetch(url)
        setAgents(agentsRes.ok ? await agentsRes.json() : [])
      } catch {}
      setLoading(false)
    }
    loadData()
  }, [projectId])

  const handleDelete = async (e: React.MouseEvent, agentId: string) => {
    e.stopPropagation()
    const res = await fetch(`http://${process.env.OTTO_NODE_ADDR}/projects/${projectId}/agents/${agentId}`, { method: 'DELETE' })
    if (res.ok) {
      setAgents(prev => prev.filter(a => a.agent_id !== agentId))
    }
  }

  const openAgentPopup = (agent: AgentDoc) => {
    setPopup({ agent, agentId: agent.agent_id, agentName: agent.config.name || 'Unnamed Agent' })
    setPopupMode('choose')
  }

  const openObservability = (agentId: string) => {
    navigate(`/projects/${projectId}/agents/${agentId}/observability`)
  }

  const openSessionsPopup = async (agent: AgentDoc) => {
    setPopupMode('sessions')
    setSessions([])
    setSessionsLoading(true)
    setBusySessions([])

    try {
      const [sessionsRes, statusRes] = await Promise.all([
        fetch(`http://${process.env.OTTO_NODE_ADDR}/projects/${projectId}/agents/${agent.agent_id}/sessions`),
        fetch(`http://${process.env.OTTO_NODE_ADDR}/projects/${projectId}/agents/${agent.agent_id}/status`),
      ])
      if (sessionsRes.ok) setSessions(await sessionsRes.json())
      if (statusRes.ok) {
        const status = await statusRes.json()
        setBusySessions(status.busySessions ?? [])
      }
    } catch {}
    setSessionsLoading(false)
  }

  const loadSessionAndNavigate = async (agentId: string, filename: string) => {
    await fetch(`http://${process.env.OTTO_NODE_ADDR}/projects/${projectId}/agents/${agentId}/load-session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename }),
    })
    navigate(`/projects/${projectId}/chat/${agentId}`)
  }

  const newChatAndNavigate = async (agentId: string) => {
    await fetch(`http://${process.env.OTTO_NODE_ADDR}/projects/${projectId}/agents/${agentId}/new-session`, { method: 'POST' })
    navigate(`/projects/${projectId}/chat/${agentId}`)
  }

  const deleteSession = async (e: React.MouseEvent, agentId: string, sessionKey: string) => {
    e.stopPropagation()
    const res = await fetch(`http://${process.env.OTTO_NODE_ADDR}/projects/${projectId}/agents/${agentId}/sessions/${sessionKey}`, { method: 'DELETE' })
    if (res.ok) {
      setSessions(prev => prev.filter(s => s.sessionKey !== sessionKey))
    }
  }

  const closePopup = () => setPopup(null)

  // Name every untitled session of every agent in the project, a few at a time
  const titleAllSessions = async () => {
    const jobs: { agentId: string; sessionKey: string }[] = []
    for (const agent of agents) {
      try {
        const res = await fetch(`http://${process.env.OTTO_NODE_ADDR}/projects/${projectId}/agents/${agent.agent_id}/sessions`)
        const list: SessionInfo[] = res.ok ? await res.json() : []
        for (const s of list) if (!s.title) jobs.push({ agentId: agent.agent_id, sessionKey: s.sessionKey })
      } catch {}
    }
    let done = 0
    setTitling({ done, total: jobs.length })
    const worker = async () => {
      for (let job = jobs.shift(); job; job = jobs.shift()) {
        try {
          await fetch(`http://${process.env.OTTO_NODE_ADDR}/projects/${projectId}/agents/${job.agentId}/sessions/${encodeURIComponent(job.sessionKey)}/title`, { method: 'POST' })
        } catch {}
        setTitling({ done: ++done, total: done + jobs.length })
      }
    }
    await Promise.all(Array.from({ length: 4 }, worker))
    setTitling(null)
  }

  // Every agent outside this project, grouped by playground: the projects first (in the
  // projects page order), then the playgrounds that are no project.
  const openClonePopup = async () => {
    setCloneOpen(true)
    setCloneGroups([])
    setCloneError(null)
    setCloneLoading(true)
    try {
      const [agentsRes, projectsRes] = await Promise.all([
        fetch(`http://${process.env.OTTO_NODE_ADDR}/projects/${projectId}/agents`),
        fetch(`http://${process.env.OTTO_NODE_ADDR}/projects`),
      ])
      const all: AgentDoc[] = agentsRes.ok ? await agentsRes.json() : []
      const projects: ProjectDoc[] = projectsRes.ok ? await projectsRes.json() : []
      const paths = new Set([...projects.map(p => p.path), ...all.map(a => a.config.playground ?? '')])
      setCloneGroups(
        [...paths]
          .filter(path => path !== project?.path)
          .map(path => ({
            path,
            title: projects.find(p => p.path === path)?.name ?? (path || 'No playground'),
            agents: all.filter(a => (a.config.playground ?? '') === path),
          }))
          .filter(g => g.agents.length > 0),
      )
    } catch {}
    setCloneLoading(false)
  }

  const cloneAgent = async (agentId: string) => {
    if (!project) return
    setCloningId(agentId)
    setCloneError(null)
    try {
      const res = await fetch(`http://${process.env.OTTO_NODE_ADDR}/projects/${projectId}/agents/${agentId}/clone`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ playground: project.path }),
      })
      const body = await res.json()
      if (!res.ok) throw new Error(body.error ?? `Clone failed (${res.status})`)
      setAgents(prev => [...prev, body])
      setCloneOpen(false)
    } catch (err) {
      setCloneError(err instanceof Error ? err.message : String(err))
    }
    setCloningId(null)
  }

  return (
    <div className="agents-page">
      <div className="agents-header">
        <div className="agents-header-text">
          <button className="agents-back-link" onClick={() => navigate(`/projects/${projectId}`)}>
            &larr; {project?.name ?? 'Project'}
          </button>
          <h1>Agents</h1>
          <p>Your active and past agent sessions</p>
        </div>
        <div className="agents-header-actions">
          <button className="clone-open-btn" onClick={titleAllSessions} disabled={!!titling || agents.length === 0}>
            {titling ? `Titling ${titling.done}/${titling.total}…` : 'Title Sessions'}
          </button>
          {project && (
            <button className="clone-open-btn" onClick={openClonePopup}>
              Clone Agent
            </button>
          )}
          <button
            className="create-btn"
            onClick={() => navigate(`/projects/${projectId}/create`)}
          >
            + New Agent
          </button>
        </div>
      </div>

      <div className="agents-grid">
        {loading && (
          <div className="agents-loading">Loading agents...</div>
        )}

        {!loading && agents.length === 0 && (
          <div className="agents-empty">
            No agents yet.{' '}
            <button
              className="link-btn"
              onClick={() => navigate(`/projects/${projectId}/create`)}
            >
              Create your first agent
            </button>{' '}
            to get started.
          </div>
        )}

        {agents.map(agent => (
          <div
            key={agent.agent_id}
            className="agent-card"
            onClick={() => openAgentPopup(agent)}
          >
            <div className="card-header">
              <span className="card-name">
                {agent.config.name || 'Unnamed Agent'}
              </span>
              <button
                className="edit-btn"
                title="Edit agent"
                onClick={e => { e.stopPropagation(); navigate(`/projects/${projectId}/agents/${agent.agent_id}/edit`) }}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
                  <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
                </svg>
              </button>
              <button
                className="edit-btn"
                title="Version history"
                onClick={e => { e.stopPropagation(); setVersionsOf(agent) }}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
                  <polyline points="3 3 3 8 8 8" />
                  <polyline points="12 7 12 12 15 15" />
                </svg>
              </button>
              <button
                className="delete-btn"
                title="Delete agent"
                onClick={e => handleDelete(e, agent.agent_id)}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="3 6 5 6 21 6" />
                  <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                  <path d="M10 11v6" />
                  <path d="M14 11v6" />
                  <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
                </svg>
              </button>
              <span className={`status-dot ${agent.status}`} title={agent.status} />
            </div>

            <span className="card-model">{agent.config.model}</span>

            {agent.config.description && (
              <span className="card-description">{agent.config.description}</span>
            )}

            <div className="card-footer">
              <div className="card-tools">
                {agent.config.builtInTools?.map(t => (
                  <span key={t} className="card-tool">{t}</span>
                ))}
              </div>
              <span className="card-time">{timeAgo(agent.created_at)}</span>
            </div>
          </div>
        ))}
      </div>

      {popup && (
        <>
          <div className="popup-backdrop" onClick={closePopup} />
          <div className="popup-modal">
            <div className="popup-header">
              {popupMode === 'sessions' && (
                <button className="popup-back" onClick={() => setPopupMode('choose')} title="Back">
                  &larr;
                </button>
              )}
              <h3>{popup.agentName}</h3>
              <button className="popup-close" onClick={closePopup}>&times;</button>
            </div>
            {popupMode === 'choose' && (
              <div className="popup-body popup-choices">
                <button className="popup-choice" onClick={() => openSessionsPopup(popup.agent)}>
                  <span className="popup-choice-title">Sessions</span>
                  <span className="popup-choice-desc">Resume a previous session or start a new chat</span>
                </button>
                <button className="popup-choice" onClick={() => openObservability(popup.agentId)}>
                  <span className="popup-choice-title">Observability</span>
                  <span className="popup-choice-desc">Inspect past sessions: tool calls, thinking, tokens</span>
                </button>
              </div>
            )}
            {popupMode === 'sessions' && (
            <div className="popup-body">
              {busySessions.length > 0 && (
                <div
                  className="popup-busy"
                  onClick={() => loadSessionAndNavigate(popup.agentId, `${popup.agentId}-${busySessions[0]}.jsonl`)}
                >
                  <span className="busy-spinner" />
                  <span>Agent is working...</span>
                  <span className="busy-goto">Go to chat &rarr;</span>
                </div>
              )}

              <button
                className="new-chat-btn"
                onClick={() => newChatAndNavigate(popup.agentId)}
              >
                + New Chat
              </button>

              {sessionsLoading && (
                <div className="popup-loading">Loading sessions...</div>
              )}

              {!sessionsLoading && sessions.length === 0 && (
                <div className="popup-empty">No saved sessions yet</div>
              )}

              {sessions.map(s => (
                <div
                  key={s.filename}
                  className="session-row"
                  onClick={() => loadSessionAndNavigate(popup.agentId, s.filename)}
                >
                  <div className="session-row-main">
                    {busySessions.includes(s.sessionKey) && <span className="busy-spinner" title="Running" />}
                    <span className="session-key" title={s.sessionKey}>{s.title || s.sessionKey}</span>
                    <span className="session-size">{formatBytes(s.sizeBytes)}</span>
                    {s.versionNumber != null && (
                      <span
                        className={`session-version${s.versionIsCurrent ? '' : ' old'}`}
                        title={s.versionIsCurrent ? 'Runs the current version' : 'Reopens on the version it started on, not the current one'}
                      >
                        v{s.versionNumber}{!s.versionIsCurrent && ' · older'}
                      </span>
                    )}
                  </div>
                  <div className="session-row-right">
                    {s.createdAt && (
                      <span className="session-time">{timeAgo(s.createdAt)}</span>
                    )}
                    <button
                      className="session-delete-btn"
                      onClick={(e) => deleteSession(e, popup.agentId, s.sessionKey)}
                      title="Delete session"
                    >
                      &times;
                    </button>
                  </div>
                </div>
              ))}
            </div>
            )}
          </div>
        </>
      )}

      {versionsOf && (
        <AgentVersionsPopup
          agentId={versionsOf.agent_id}
          agentName={versionsOf.config.name || 'Unnamed Agent'}
          onClose={() => setVersionsOf(null)}
          onRestored={doc => setAgents(prev => prev.map(a => (a.agent_id === versionsOf.agent_id ? doc as AgentDoc : a)))}
        />
      )}

      {cloneOpen && project && (
        <>
          <div className="popup-backdrop" onClick={() => setCloneOpen(false)} />
          <div className="popup-modal clone-modal">
            <div className="popup-header">
              <h3>Clone an agent</h3>
              <button className="popup-close" onClick={() => setCloneOpen(false)}>&times;</button>
            </div>
            <div className="popup-body">
              <p className="clone-hint">
                Copies its instructions, model and tools into {project.name}. Its sessions stay
                with the original.
              </p>

              {cloneError && <div className="clone-error">{cloneError}</div>}

              {cloneLoading && <div className="popup-loading">Loading agents...</div>}

              {!cloneLoading && cloneGroups.length === 0 && (
                <div className="popup-empty">No agents in other projects</div>
              )}

              {cloneGroups.map(g => (
                <div key={g.path} className="clone-group">
                  <span className="clone-group-title" title={g.path}>{g.title}</span>
                  {g.agents.map(a => (
                    <div key={a.agent_id} className="clone-row">
                      <div className="clone-row-main">
                        <span className="clone-row-name">{a.config.name || 'Unnamed Agent'}</span>
                        <span className="card-model">{a.config.model}</span>
                        {a.config.description && (
                          <span className="card-description">{a.config.description}</span>
                        )}
                        <div className="card-tools">
                          {[
                            ...(a.config.builtInTools ?? []),
                            ...Object.keys(a.config.mcpServers ?? {}),
                            ...Object.keys(a.config.subAgents ?? {}),
                          ].map((t, i) => (
                            <span key={`${i}-${t}`} className="card-tool">{t}</span>
                          ))}
                        </div>
                      </div>
                      <button
                        className="clone-btn"
                        disabled={cloningId !== null}
                        onClick={() => cloneAgent(a.agent_id)}
                      >
                        {cloningId === a.agent_id ? 'Cloning...' : 'Clone'}
                      </button>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  )
}
