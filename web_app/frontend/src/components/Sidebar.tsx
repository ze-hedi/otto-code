import { useEffect, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import {
  Bot,
  FolderKanban,
  House,
  LayoutDashboard,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
  Workflow,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { FileReader, SidebarFiles } from './SidebarFiles'
import type { OpenFile } from './SidebarFiles'
import './Sidebar.css'

interface RunningAgent {
  agent_id: string
  name: string
  playground?: string
}

interface ProjectDoc {
  project_id: string
  name: string
  path: string
}

const COLLAPSED_KEY = 'otto.sidebar.collapsed'

function readCollapsed() {
  try {
    return localStorage.getItem(COLLAPSED_KEY) === '1'
  } catch {
    return false
  }
}

export function Sidebar() {
  const [running, setRunning] = useState<RunningAgent[]>([])
  const [projects, setProjects] = useState<ProjectDoc[]>([])
  const [projectsLoaded, setProjectsLoaded] = useState(false)
  const [collapsed, setCollapsed] = useState(readCollapsed)
  const [openFile, setOpenFile] = useState<OpenFile | null>(null)
  const { pathname } = useLocation()

  // The project in the URL, if any ("/projects/new" is the creation form, not a project).
  const routeProject = pathname.match(/^\/projects\/([^/]+)/)?.[1]
  const projectId = routeProject && routeProject !== 'new' ? routeProject : undefined
  const project = projects.find((p) => p.project_id === projectId)
  // Keep the project nav while the list loads; hide it for ids that match no project.
  const showProjectNav = projectId !== undefined && (project !== undefined || !projectsLoaded)
  // A file stays open while its project is shown.
  const readerFile = openFile && openFile.projectId === projectId ? openFile : null

  // Refetch when the project changes, so a project created a moment ago gets its name.
  useEffect(() => {
    fetch(`http://${process.env.OTTO_NODE_ADDR}/projects`)
      .then((r) => r.json())
      .then((data) => {
        setProjects(Array.isArray(data) ? data : [])
        setProjectsLoaded(true)
      })
      .catch(() => {})
  }, [projectId])

  // Agents streaming in the open project's runtime pod
  useEffect(() => {
    if (!projectId) {
      setRunning([])
      return
    }
    const load = () =>
      fetch(`http://${process.env.OTTO_NODE_ADDR}/projects/${projectId}/agents/running`)
        .then((r) => r.json())
        .then((data) => setRunning(Array.isArray(data) ? data : []))
        .catch(() => {})
    load()
    const timer = setInterval(load, 3000)
    return () => clearInterval(timer)
  },[projectId])

  function toggleCollapsed() {
    const next = !collapsed
    setCollapsed(next)
    try {
      localStorage.setItem(COLLAPSED_KEY, next ? '1' : '0')
    } catch {
      // Private mode: the choice just isn't remembered.
    }
  }

  // Running agents with their project; agents whose playground matches no project are skipped.
  const runningItems = running.flatMap((agent) => {
    const owner = projects.find((p) => p.path === agent.playground)
    return owner ? [{ agent, project: owner }] : []
  })

  const under = (prefix: string) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  const base = `/projects/${projectId}`

  const navItem = (to: string, Icon: LucideIcon, label: string, active: boolean) => (
    <Link
      key={to}
      to={to}
      className={`sidebar-item${active ? ' is-active' : ''}`}
      aria-current={active ? 'page' : undefined}
      title={collapsed ? label : undefined}
    >
      <Icon className="sidebar-item-icon" aria-hidden="true" />
      <span className="sidebar-item-label">{label}</span>
    </Link>
  )

  return (
    <>
      <aside className={`app-sidebar${collapsed ? ' collapsed' : ''}`} aria-label="Main navigation">
        <Link to="/" className="sidebar-brand" title="otto">
          <svg className="sidebar-logo" viewBox="0 0 24 24" aria-hidden="true">
            <rect width="24" height="24" rx="7" />
            <circle cx="12" cy="12" r="5.2" fill="none" stroke="#fff" strokeWidth="2.2" />
            <circle cx="12" cy="12" r="1.7" fill="#fff" />
          </svg>
          <span className="sidebar-wordmark">otto</span>
        </Link>

        <nav className="sidebar-section">
          {navItem('/', FolderKanban, 'Projects', pathname === '/' || pathname === '/projects/new')}
          {navItem('/dashboards', LayoutDashboard, 'Dashboards', under('/dashboards'))}
          {navItem('/settings', Settings, 'Settings', under('/settings'))}
        </nav>

        {showProjectNav && (
          <nav className="sidebar-section" aria-label="Project">
            <div className="sidebar-section-label eyebrow" title={project?.name}>
              {project?.name ?? 'Project'}
            </div>
            {navItem(base, House, 'Overview', pathname === base)}
            {navItem(
              `${base}/agents`,
              Bot,
              'Agents',
              under(`${base}/agents`) || under(`${base}/create`) || under(`${base}/chat`),
            )}
            {navItem(
              `${base}/workflows`,
              Workflow,
              'Workflows',
              under(`${base}/workflows`) || under(`${base}/workflow`),
            )}
            {navItem(`${base}/knowledge-graph`, Network, 'Knowledge graph', under(`${base}/knowledge-graph`))}
          </nav>
        )}

        {showProjectNav && !collapsed && <SidebarFiles projectId={projectId} open={readerFile} onOpen={setOpenFile} />}

        <div className="sidebar-section">
          <div className="sidebar-section-label eyebrow">
            Running
            {runningItems.length > 0 && <span className="sidebar-count">{runningItems.length}</span>}
          </div>
          {runningItems.length === 0 && <div className="sidebar-empty">No agents running</div>}
          {runningItems.map(({ agent, project: owner }) => {
            const to = `/projects/${owner.project_id}/chat/${agent.agent_id}`
            const active = pathname === to
            return (
              <Link
                key={agent.agent_id}
                to={to}
                className={`sidebar-item sidebar-run${active ? ' is-active' : ''}`}
                aria-current={active ? 'page' : undefined}
                title={`${agent.name} · ${owner.name}`}
              >
                <span className="spinner spinner-sm" aria-hidden="true" />
                <span className="sidebar-run-text">
                  <span className="sidebar-item-label">{agent.name}</span>
                  <span className="sidebar-run-project">{owner.name}</span>
                </span>
              </Link>
            )
          })}
        </div>

        <div className="sidebar-footer">
          <button
            type="button"
            className="sidebar-item sidebar-toggle"
            onClick={toggleCollapsed}
            title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-expanded={!collapsed}
          >
            {collapsed ? (
              <PanelLeftOpen className="sidebar-item-icon" aria-hidden="true" />
            ) : (
              <PanelLeftClose className="sidebar-item-icon" aria-hidden="true" />
            )}
            <span className="sidebar-item-label">Collapse</span>
          </button>
        </div>
      </aside>
      {readerFile && <FileReader file={readerFile} onClose={() => setOpenFile(null)} />}
    </>
  )
}
