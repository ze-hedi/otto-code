import { useCallback, useEffect, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { ChartLine, ChevronDown, ChevronRight, FileText, Image, RefreshCw, X } from 'lucide-react'
import { MathMarkdown } from './MathMarkdown'

// The markdown folders of the project (.artefact, .experiments), ported from the benders_tui
// plotter's "Files" sidebar: the tree sits in the app sidebar, a file opens in a reading pane next
// to it, and an experiment JSON opens in the Benders monitor.

interface FileNode {
  name: string
  path: string
  size?: number // set on data files (JSON), which open in the Benders monitor
  image?: boolean // set on PNG files, shown as images
  children?: FileNode[]
}

interface FileSection {
  key: string
  title: string
  folder: string
  tree: FileNode[]
  error?: string
}

export interface OpenFile {
  projectId: string
  section: string
  folder: string
  path: string
  image?: boolean
}

const API = `http://${process.env.OTTO_NODE_ADDR}/projects`
const enc = encodeURIComponent

export function SidebarFiles({
  projectId,
  open,
  onOpen,
}: {
  projectId: string
  open: OpenFile | null
  onOpen: (file: OpenFile) => void
}) {
  const navigate = useNavigate()
  const [sections, setSections] = useState<FileSection[]>([])
  const [error, setError] = useState<string | null>(null)
  // Folders start closed; sections start open.
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [closedSections, setClosedSections] = useState<Set<string>>(new Set())

  const load = useCallback(() => {
    fetch(`${API}/${projectId}/files`)
      .then(async (res) => {
        const json = await res.json()
        if (!res.ok) throw new Error(json.error)
        setSections(json)
        setError(null)
      })
      .catch((e) => {
        setSections([])
        setError(e.message || 'Server not reachable')
      })
  }, [projectId])

  useEffect(() => {
    setExpanded(new Set())
    load()
  }, [load])

  const toggle = (set: Set<string>, key: string) => {
    const next = new Set(set)
    if (!next.delete(key)) next.add(key)
    return next
  }

  // Projects without these folders get no Files section.
  if (sections.length === 0 && !error) return null

  const renderNodes = (section: FileSection, nodes: FileNode[], depth: number) =>
    nodes.map((node) => {
      const indent = { paddingLeft: 10 + depth * 12 }
      if (node.size !== undefined) {
        return (
          <button
            key={node.path}
            type="button"
            className="sidebar-item sidebar-file"
            style={indent}
            title={`Open ${node.path} in the Benders monitor`}
            onClick={() => navigate(`/projects/${projectId}/benders?experiment=${enc(node.path)}`)}
          >
            <ChartLine className="sidebar-file-icon" aria-hidden="true" />
            <span className="sidebar-item-label">{node.name}</span>
            <span className="sidebar-file-size">{(node.size / 1024 / 1024).toFixed(1)} MB</span>
          </button>
        )
      }
      if (!node.children) {
        const active = open?.section === section.key && open.path === node.path
        const Icon = node.image ? Image : FileText
        return (
          <button
            key={node.path}
            type="button"
            className={`sidebar-item sidebar-file${active ? ' is-active' : ''}`}
            style={indent}
            title={node.path}
            onClick={() =>
              onOpen({ projectId, section: section.key, folder: section.folder, path: node.path, image: node.image })
            }
          >
            <Icon className="sidebar-file-icon" aria-hidden="true" />
            <span className="sidebar-item-label">{node.name}</span>
          </button>
        )
      }
      const key = `${section.key}/${node.path}`
      const isOpen = expanded.has(key)
      const Chevron = isOpen ? ChevronDown : ChevronRight
      return (
        <div key={node.path} className="sidebar-file-dir">
          <button
            type="button"
            className="sidebar-item sidebar-file"
            style={indent}
            title={node.path}
            aria-expanded={isOpen}
            onClick={() => setExpanded((prev) => toggle(prev, key))}
          >
            <Chevron className="sidebar-file-icon" aria-hidden="true" />
            <span className="sidebar-item-label">{node.name}</span>
          </button>
          {isOpen && renderNodes(section, node.children, depth + 1)}
        </div>
      )
    })

  return (
    <nav className="sidebar-section sidebar-files" aria-label="Files">
      <div className="sidebar-section-label eyebrow">
        Files
        <button type="button" className="sidebar-files-refresh" title="Refresh" aria-label="Refresh files" onClick={load}>
          <RefreshCw aria-hidden="true" />
        </button>
      </div>
      {error && <div className="sidebar-empty">{error}</div>}
      {sections.map((section) => {
        const isOpen = !closedSections.has(section.key)
        const Chevron = isOpen ? ChevronDown : ChevronRight
        return (
          <div key={section.key} className="sidebar-file-section">
            <button
              type="button"
              className="sidebar-item sidebar-file sidebar-file-section-title"
              title={section.folder}
              aria-expanded={isOpen}
              onClick={() => setClosedSections((prev) => toggle(prev, section.key))}
            >
              <Chevron className="sidebar-file-icon" aria-hidden="true" />
              <span className="sidebar-item-label">{section.title}</span>
            </button>
            {isOpen && section.error && <div className="sidebar-empty">{section.error}</div>}
            {isOpen && section.tree.length === 0 && !section.error && (
              <div className="sidebar-empty">No markdown files in {section.folder}</div>
            )}
            {isOpen && renderNodes(section, section.tree, 1)}
          </div>
        )
      })}
    </nav>
  )
}

const MIN_WIDTH = 280
const DEFAULT_WIDTH = 480

// The file opened from the sidebar, in a pane between the sidebar and the page. Drag its right
// edge to resize (double-click resets); the page keeps at least 400px.
export function FileReader({ file, onClose }: { file: OpenFile; onClose: () => void }) {
  const [content, setContent] = useState<string | null>(null)
  const [width, setWidth] = useState(DEFAULT_WIDTH)
  const base = `${API}/${file.projectId}/files/${file.section}`
  const fullPath = `${file.folder}/${file.path}`
  const imageUrl = `${base}/image?path=${enc(file.path)}`

  useEffect(() => {
    if (file.image) return
    let cancelled = false
    setContent(null)
    fetch(`${base}/file?path=${enc(file.path)}`)
      .then(async (res) => {
        const json = await res.json()
        if (!res.ok) throw new Error(json.error)
        if (!cancelled) setContent(json.content)
      })
      .catch((e) => {
        if (!cancelled) setContent(`Error: ${e.message || 'Server not reachable'}`)
      })
    return () => {
      cancelled = true
    }
  }, [base, file.path, file.image])

  const startResize = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault()
    const startX = e.clientX
    const startWidth = width
    const onMove = (ev: PointerEvent) => {
      const max = window.innerWidth - 400
      setWidth(Math.max(MIN_WIDTH, Math.min(max, startWidth + ev.clientX - startX)))
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      document.body.classList.remove('file-reader-resizing')
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    document.body.classList.add('file-reader-resizing')
  }

  return (
    <aside className="file-reader" style={{ width }} aria-label={fullPath}>
      <div className="file-reader-header">
        <span className="file-reader-path" title={fullPath}>
          {fullPath}
        </span>
        <button type="button" className="btn btn-ghost btn-sm btn-icon" title="Close" aria-label="Close file" onClick={onClose}>
          <X aria-hidden="true" />
        </button>
      </div>
      <div className="file-reader-body">
        {file.image ? (
          <a href={imageUrl} target="_blank" rel="noreferrer" title="Open full size">
            <img className="file-reader-image" src={imageUrl} alt={file.path} />
          </a>
        ) : content === null ? (
          <p className="page-status" role="status">
            <span className="spinner" aria-hidden="true" />
            Loading…
          </p>
        ) : (
          <div className="prose">
            <MathMarkdown>{content}</MathMarkdown>
          </div>
        )}
      </div>
      <div
        className="file-reader-resizer"
        title="Drag to resize, double-click to reset"
        onPointerDown={startResize}
        onDoubleClick={() => setWidth(DEFAULT_WIDTH)}
      />
    </aside>
  )
}
