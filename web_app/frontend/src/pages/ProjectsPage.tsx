import { useState, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { CircleAlert, FolderGit2, Plus, Trash2 } from 'lucide-react'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { Modal } from '../components/Modal'
import './ProjectsPage.css'

interface ProjectDoc {
  project_id: string
  name: string
  path: string
  description?: string
  created_at: string
  updated_at: string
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

export function ProjectsPage() {
  const [projects, setProjects] = useState<ProjectDoc[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  // The project waiting for delete confirmation, and the outcome of the delete.
  const [toDelete, setToDelete] = useState<ProjectDoc | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState('')
  // The project being opened: chat and observability run on separate pods, so pick one first
  const [toOpen, setToOpen] = useState<ProjectDoc | null>(null)
  const navigate = useNavigate()

  useEffect(() => {
    fetch(`http://${process.env.OTTO_NODE_ADDR}/projects`)
      .then(r => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`)
        return r.json()
      })
      .then(data => setProjects(data))
      .catch(() => setLoadError(true))
      .finally(() => setLoading(false))
  }, [])

  const handleDelete = async (projectId: string) => {
    setDeleting(true)
    setDeleteError('')
    try {
      const res = await fetch(`http://${process.env.OTTO_NODE_ADDR}/projects/${projectId}`, { method: 'DELETE' })
      if (res.ok) {
        setProjects(prev => prev.filter(p => p.project_id !== projectId))
      } else {
        setDeleteError(`The server answered HTTP ${res.status}.`)
      }
    } catch {
      setDeleteError(`The backend on ${process.env.OTTO_NODE_ADDR} may be down.`)
    } finally {
      setToDelete(null)
      setDeleting(false)
    }
  }

  return (
    <div className="page">
      <header className="page-header">
        <div className="page-header-row">
          <div className="page-heading">
            <h1 className="page-title">Projects</h1>
            <p className="page-subtitle">
              Each project points otto at one code directory. Open one to work on its agents,
              workflows and knowledge graph.
            </p>
          </div>
          <div className="page-actions">
            <button type="button" className="btn btn-primary" onClick={() => navigate('/projects/new')}>
              <Plus aria-hidden="true" />
              New project
            </button>
          </div>
        </div>
      </header>

      {loading && (
        <p className="page-status" role="status">
          <span className="spinner" aria-hidden="true" />
          Loading projects…
        </p>
      )}

      {loadError && (
        <div className="callout callout-danger" role="alert">
          <CircleAlert aria-hidden="true" />
          <span>
            <strong>Couldn't load projects.</strong> The backend on {process.env.OTTO_NODE_ADDR} may be down.
          </span>
        </div>
      )}

      {deleteError && (
        <div className="callout callout-danger" role="alert">
          <CircleAlert aria-hidden="true" />
          <span>
            <strong>Couldn't delete the project.</strong> {deleteError}
          </span>
        </div>
      )}

      {!loading && !loadError && projects.length === 0 && (
        <div className="empty-state">
          <div className="empty-state-icon">
            <FolderGit2 aria-hidden="true" />
          </div>
          <h2 className="empty-state-title">No projects yet</h2>
          <p className="empty-state-text">
            Create a project for a code directory, then build agents and workflows that work on it.
          </p>
          <button type="button" className="btn" onClick={() => navigate('/projects/new')}>
            <Plus aria-hidden="true" />
            New project
          </button>
        </div>
      )}

      {projects.length > 0 && (
        <section className="card-grid pp-grid" aria-label="Projects">
          {projects.map(project => (
            <article key={project.project_id} className="card card-interactive pp-card">
              <div className="pp-card-head">
                <FolderGit2 className="pp-card-icon" aria-hidden="true" />
                <button
                  type="button"
                  className="card-link pp-card-name pp-card-open truncate"
                  title={project.name}
                  onClick={() => setToOpen(project)}
                >
                  {project.name}
                </button>
                <div className="card-actions">
                  <button
                    type="button"
                    className="btn btn-sm btn-icon btn-danger-ghost"
                    aria-label={`Delete project ${project.name}`}
                    title="Delete project"
                    onClick={() => setToDelete(project)}
                  >
                    <Trash2 aria-hidden="true" />
                  </button>
                </div>
              </div>
              <span className="pp-card-path truncate" title={project.path}>
                {project.path}
              </span>
              {project.description && <p className="pp-card-desc">{project.description}</p>}
              <span className="pp-card-time" title={new Date(project.updated_at).toLocaleString()}>
                Updated {timeAgo(project.updated_at)}
              </span>
            </article>
          ))}
        </section>
      )}

      {toOpen && (
        <Modal title={toOpen.name} size="sm" onClose={() => setToOpen(null)} bodyClassName="pp-modes">
          <button type="button" className="pp-mode" onClick={() => navigate(`/projects/${toOpen.project_id}`)}>
            <span className="pp-mode-title">Chat</span>
            <span className="pp-mode-desc">Chat with agents, run workflows, browse the knowledge graph</span>
          </button>
          <button type="button" className="pp-mode" onClick={() => navigate(`/projects/${toOpen.project_id}/observability`)}>
            <span className="pp-mode-title">Observability</span>
            <span className="pp-mode-desc">Inspect agents' past sessions: tool calls, thinking, tokens</span>
          </button>
        </Modal>
      )}

      {toDelete && (
        <ConfirmDialog
          title="Delete project"
          confirmLabel="Delete project"
          pending={deleting}
          onConfirm={() => handleDelete(toDelete.project_id)}
          onCancel={() => setToDelete(null)}
        >
          <p>
            Delete <strong>{toDelete.name}</strong>? The project is removed from otto. Files in{' '}
            <span className="pp-dialog-path">{toDelete.path}</span> are not touched.
          </p>
        </ConfirmDialog>
      )}
    </div>
  )
}
