import { useState, useEffect } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import './ProjectHomePage.css'

interface ProjectDoc {
  project_id: string
  name: string
  path: string
  description?: string
}

export function ProjectHomePage() {
  const { projectId } = useParams<{ projectId: string }>()
  const [project, setProject] = useState<ProjectDoc | null>(null)
  const [loading, setLoading] = useState(true)
  const navigate = useNavigate()

  useEffect(() => {
    fetch(`http://localhost:4000/projects`)
      .then(r => r.ok ? r.json() : [])
      .then((projects: ProjectDoc[]) => {
        const found = projects.find(p => p.project_id === projectId) ?? null
        setProject(found)
      })
      .catch(() => {})
      .finally(() => setLoading(false))
  }, [projectId])

  if (loading) return <div className="project-home-loading">Loading...</div>
  if (!project) return <div className="project-home-loading">Project not found.</div>

  return (
    <div className="project-home-page">
      <div className="project-home-header">
        <button className="project-back-link" onClick={() => navigate('/')}>
          &larr; Projects
        </button>
        <div className="project-home-title">
          <h1>{project.name}</h1>
          <span className="project-home-path">{project.path}</span>
        </div>
        {project.description && (
          <p className="project-home-description">{project.description}</p>
        )}
      </div>

      <div className="project-home-cards">
        <button
          className="project-home-card"
          onClick={() => navigate(`/projects/${projectId}/agents`)}
        >
          <div className="project-home-card-icon">
            <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="8" r="4" />
              <path d="M6 21v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2" />
            </svg>
          </div>
          <h2>Agents</h2>
          <p>Create and manage individual AI agents with custom tools and instructions.</p>
        </button>

        <button
          className="project-home-card"
          onClick={() => navigate(`/projects/${projectId}/workflows`)}
        >
          <div className="project-home-card-icon">
            <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="3" width="6" height="6" rx="1" />
              <rect x="15" y="3" width="6" height="6" rx="1" />
              <rect x="9" y="15" width="6" height="6" rx="1" />
              <path d="M6 9v3a1 1 0 0 0 1 1h3" />
              <path d="M18 9v3a1 1 0 0 1-1 1h-3" />
            </svg>
          </div>
          <h2>Workflows</h2>
          <p>Design multi-step pipelines that chain agents together.</p>
        </button>

        <button
          className="project-home-card"
          onClick={() => navigate(`/projects/${projectId}/sleeping`)}
        >
          <div className="project-home-card-icon">
            <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 12.79A9 9 0 1 1 11.21 3a7 7 0 0 0 9.79 9.79z" />
            </svg>
          </div>
          <h2>Sleeping Mode</h2>
          <p>Distill session histories into long-term memory.</p>
        </button>

        <button
          className="project-home-card"
          onClick={() => navigate(`/projects/${projectId}/knowledge-graph`)}
        >
          <div className="project-home-card-icon">
            <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="5" cy="6" r="2.5" />
              <circle cx="19" cy="6" r="2.5" />
              <circle cx="12" cy="18" r="2.5" />
              <path d="M7.5 6h9" />
              <path d="M6.3 8.2l4.4 7.6" />
              <path d="M17.7 8.2l-4.4 7.6" />
            </svg>
          </div>
          <h2>Knowledge Graph</h2>
          <p>Explore the code graph the knowledge graph creator agent built.</p>
        </button>
      </div>
    </div>
  )
}
