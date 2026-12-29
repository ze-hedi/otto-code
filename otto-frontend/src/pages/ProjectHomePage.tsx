import { useState, useEffect } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import {
  ArrowLeft,
  Bot,
  ChartLine,
  ChevronRight,
  CircleAlert,
  FolderGit2,
  FolderX,
  Network,
  Workflow,
} from 'lucide-react'
import { Breadcrumbs } from '../components/Breadcrumbs'
import './ProjectHomePage.css'

interface ProjectDoc {
  project_id: string
  name: string
  path: string
  description?: string
}

// The Benders monitor (former benders_tui/ts-plotter) belongs to the benders_tui project only.
const isBendersProject = (path: string) => path.replace(/\/+$/, '').endsWith('/benders_tui')

export function ProjectHomePage() {
  const { projectId } = useParams<{ projectId: string }>()
  const [project, setProject] = useState<ProjectDoc | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const navigate = useNavigate()

  useEffect(() => {
    fetch(`http://${process.env.OTTO_NODE_ADDR}/projects`)
      .then(r => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`)
        return r.json()
      })
      .then((projects: ProjectDoc[]) => {
        const found = projects.find(p => p.project_id === projectId) ?? null
        setProject(found)
        setLoadError(false)
      })
      .catch(() => setLoadError(true))
      .finally(() => setLoading(false))
  }, [projectId])

  if (loading) {
    return (
      <div className="page">
        <p className="page-status" role="status">
          <span className="spinner" aria-hidden="true" />
          Loading project…
        </p>
      </div>
    )
  }

  if (loadError) {
    return (
      <div className="page">
        <header className="page-header">
          <Breadcrumbs items={[{ label: 'Projects', to: '/' }]} />
        </header>
        <div className="callout callout-danger" role="alert">
          <CircleAlert aria-hidden="true" />
          <span>
            <strong>Couldn't load the project.</strong> The backend on {process.env.OTTO_NODE_ADDR} may be down.
          </span>
        </div>
      </div>
    )
  }

  if (!project) {
    return (
      <div className="page">
        <header className="page-header">
          <Breadcrumbs items={[{ label: 'Projects', to: '/' }]} />
        </header>
        <div className="empty-state">
          <div className="empty-state-icon">
            <FolderX aria-hidden="true" />
          </div>
          <h1 className="empty-state-title">Project not found</h1>
          <p className="empty-state-text">It may have been deleted, or the link is out of date.</p>
          <button type="button" className="btn" onClick={() => navigate('/')}>
            <ArrowLeft aria-hidden="true" />
            Back to projects
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="page">
      <header className="page-header">
        <Breadcrumbs items={[{ label: 'Projects', to: '/' }]} />
        <div className="page-header-row">
          <div className="page-heading">
            <h1 className="page-title">{project.name}</h1>
            <p className="ph-path">
              <FolderGit2 aria-hidden="true" />
              <span className="truncate" title={project.path}>
                {project.path}
              </span>
            </p>
            {project.description && <p className="page-subtitle">{project.description}</p>}
          </div>
        </div>
      </header>

      <nav className="ph-sections" aria-label="Project sections">
        <Link className="card card-interactive ph-section" to={`/projects/${projectId}/agents`}>
          <span className="icon-tile ph-section-icon">
            <Bot aria-hidden="true" />
          </span>
          <span className="ph-section-text">
            <span className="ph-section-title">Agents</span>
            <span className="ph-section-desc">
              Create and manage individual AI agents with custom tools and instructions.
            </span>
          </span>
          <ChevronRight className="ph-section-chevron" aria-hidden="true" />
        </Link>

        <Link className="card card-interactive ph-section" to={`/projects/${projectId}/workflows`}>
          <span className="icon-tile ph-section-icon">
            <Workflow aria-hidden="true" />
          </span>
          <span className="ph-section-text">
            <span className="ph-section-title">Workflows</span>
            <span className="ph-section-desc">Design multi-step pipelines that chain agents together.</span>
          </span>
          <ChevronRight className="ph-section-chevron" aria-hidden="true" />
        </Link>

        <Link className="card card-interactive ph-section" to={`/projects/${projectId}/knowledge-graph`}>
          <span className="icon-tile ph-section-icon">
            <Network aria-hidden="true" />
          </span>
          <span className="ph-section-text">
            <span className="ph-section-title">Knowledge graph</span>
            <span className="ph-section-desc">
              Explore the code graph the knowledge graph creator agent built.
            </span>
          </span>
          <ChevronRight className="ph-section-chevron" aria-hidden="true" />
        </Link>

        {isBendersProject(project.path) && (
          <Link className="card card-interactive ph-section" to={`/projects/${projectId}/benders`}>
            <span className="icon-tile ph-section-icon">
              <ChartLine aria-hidden="true" />
            </span>
            <span className="ph-section-text">
              <span className="ph-section-title">Benders monitor</span>
              <span className="ph-section-desc">
                Follow a Benders decomposition run live: bounds, subproblems, constraints, master.
              </span>
            </span>
            <ChevronRight className="ph-section-chevron" aria-hidden="true" />
          </Link>
        )}
      </nav>
    </div>
  )
}
