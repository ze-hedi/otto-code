import { useEffect, useState } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import { ChevronRight, CircleAlert, FolderOpen, Radio } from 'lucide-react'
import { Breadcrumbs } from '../components/Breadcrumbs'
import type { Crumb } from '../components/Breadcrumbs'
import { Modal } from '../components/Modal'
import BendersRun, { API } from '../benders/BendersRun'
import './ProjectHomePage.css'
import './BendersPage.css'

type Mode = 'choose' | 'stream' | 'load'

interface SaveFile {
  name: string
  modified: number
  size: number
}

// A new run (POST /set) reloads the page (see BendersRun), which must come back to the stream with
// the same save name. Read once per page load, at module level: StrictMode runs initializers twice.
let resumedName =
  sessionStorage.getItem('bendersSkipReset') === '1' ? sessionStorage.getItem('bendersSaveName') : null
sessionStorage.removeItem('bendersSkipReset')

// Entry page: "Stream" mounts the live view (its polling starts on mount, so it must not be
// mounted before the choice); "Load" lists the saved runs and opens the chosen one.
export function BendersPage() {
  const { projectId = '' } = useParams<{ projectId: string }>()
  // Set when a JSON of .experiments is opened from Files in the sidebar.
  const experimentPath = useSearchParams()[0].get('experiment')
  const [projectName, setProjectName] = useState<string | null>(null)
  const [resumed] = useState(resumedName)
  const [mode, setMode] = useState<Mode>(resumed !== null ? 'stream' : 'choose')
  const [saveName, setSaveName] = useState(resumed ?? '')
  const [askName, setAskName] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saves, setSaves] = useState<SaveFile[] | null>(null)
  const [loadName, setLoadName] = useState<string | null>(null)

  // Consumed by this visit: coming back to the page later starts from the choice again.
  useEffect(() => {
    resumedName = null
  }, [])

  useEffect(() => {
    fetch(`http://${process.env.OTTO_NODE_ADDR}/projects`)
      .then(r => r.json())
      .then((projects: { project_id: string; name: string }[]) =>
        setProjectName(projects.find(p => p.project_id === projectId)?.name ?? null),
      )
      .catch(() => {})
  }, [projectId])

  useEffect(() => {
    if (mode !== 'load') return
    setSaves(null)
    setError(null)
    fetch(`${API}/saves?project=${encodeURIComponent(projectId)}`)
      .then(async res => {
        const json = await res.json()
        if (!res.ok) throw new Error(json.error)
        setSaves(json)
      })
      .catch(e => {
        setSaves([])
        setError(e.message || 'Server not reachable')
      })
  }, [mode, projectId])

  // The server auto-saves to this name when the run ends; the name is also what Save/Load use.
  const startStream = async () => {
    try {
      const res = await fetch(`${API}/save_name`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ project: projectId, name: saveName }),
      })
      const json = await res.json()
      if (!res.ok) return setError(json.error ?? 'Invalid name')
      sessionStorage.setItem('bendersSaveName', json.name)
      setSaveName(json.name)
      setAskName(false)
      setMode('stream')
    } catch {
      setError('Server not reachable')
    }
  }

  const project: Crumb = { label: projectName ?? 'Project', to: `/projects/${projectId}` }
  const crumbs = (current: string): Crumb[] => [{ label: 'Projects', to: '/' }, project, { label: current }]

  if (experimentPath) {
    // Keyed by path: opening another experiment from the sidebar mounts a fresh view.
    return (
      <BendersRun
        key={experimentPath}
        projectId={projectId}
        crumbs={crumbs(`Benders · ${experimentPath}`)}
        saveName=""
        fromNewRun={false}
        experimentPath={experimentPath}
      />
    )
  }
  if (mode === 'stream') {
    return (
      <BendersRun
        projectId={projectId}
        crumbs={crumbs(`Benders · ${saveName}`)}
        saveName={saveName}
        fromNewRun={resumed !== null}
      />
    )
  }
  if (mode === 'load' && loadName) {
    return (
      <BendersRun projectId={projectId} crumbs={crumbs(`Benders · ${loadName}`)} saveName={loadName} fromNewRun={false} loadName={loadName} />
    )
  }

  if (mode === 'load') {
    return (
      <div className="page page-narrow">
        <header className="page-header">
          <Breadcrumbs items={crumbs('Benders')} />
          <div className="page-header-row">
            <div className="page-heading">
              <h1 className="page-title">Load a saved run</h1>
              <p className="page-subtitle">JSON snapshots at the root of the project folder.</p>
            </div>
            <div className="page-actions">
              <button type="button" className="btn" onClick={() => setMode('choose')}>
                Back
              </button>
            </div>
          </div>
        </header>
        {error && (
          <div className="callout callout-danger" role="alert">
            <CircleAlert aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}
        {saves === null && (
          <p className="page-status" role="status">
            <span className="spinner" aria-hidden="true" />
            Loading…
          </p>
        )}
        {saves?.length === 0 && !error && <p className="page-status">No saved runs found.</p>}
        {!!saves?.length && (
          <div className="card bd-saves">
            {saves.map(s => (
              <button key={s.name} type="button" className="list-row" onClick={() => setLoadName(s.name)}>
                <span className="list-row-text">
                  <span className="list-row-title">{s.name}</span>
                  <span className="list-row-meta">
                    {new Date(s.modified).toLocaleString()} · {(s.size / 1024).toFixed(0)} KB
                  </span>
                </span>
                <ChevronRight aria-hidden="true" />
              </button>
            ))}
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="page">
      <header className="page-header">
        <Breadcrumbs items={crumbs('Benders')} />
        <div className="page-header-row">
          <div className="page-heading">
            <h1 className="page-title">Benders monitor</h1>
            <p className="page-subtitle">
              Follow a Benders decomposition run live, or open a saved one. The solver posts its run to port 3123.
            </p>
          </div>
        </div>
      </header>

      <nav className="ph-sections bd-choices" aria-label="Benders">
        <button type="button" className="card card-interactive ph-section" onClick={() => setAskName(true)}>
          <span className="icon-tile ph-section-icon">
            <Radio aria-hidden="true" />
          </span>
          <span className="ph-section-text">
            <span className="ph-section-title">Stream</span>
            <span className="ph-section-desc">Follow a running Benders live.</span>
          </span>
          <ChevronRight className="ph-section-chevron" aria-hidden="true" />
        </button>
        <button type="button" className="card card-interactive ph-section" onClick={() => setMode('load')}>
          <span className="icon-tile ph-section-icon">
            <FolderOpen aria-hidden="true" />
          </span>
          <span className="ph-section-text">
            <span className="ph-section-title">Load</span>
            <span className="ph-section-desc">Open a saved run.</span>
          </span>
          <ChevronRight className="ph-section-chevron" aria-hidden="true" />
        </button>
      </nav>

      {askName && (
        <Modal
          title="Save this run as"
          size="sm"
          onClose={() => setAskName(false)}
          footer={
            <>
              <button type="button" className="btn" onClick={() => setAskName(false)}>
                Cancel
              </button>
              <button type="submit" form="bd-save-name" className="btn btn-primary">
                Start
              </button>
            </>
          }
        >
          <form
            id="bd-save-name"
            className="field"
            onSubmit={e => {
              e.preventDefault()
              void startStream()
            }}
          >
            <input
              autoFocus
              className="input"
              value={saveName}
              aria-invalid={!!error}
              onChange={e => {
                setSaveName(e.target.value)
                setError(null)
              }}
              placeholder="benders_save"
            />
            <span className={error ? 'field-error' : 'field-hint'}>
              {error ?? 'Saved as <name>.json in the project folder, automatically when the run ends and on Save.'}
            </span>
          </form>
        </Modal>
      )}
    </div>
  )
}
