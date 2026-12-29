import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { CircleAlert } from 'lucide-react'
import { Breadcrumbs } from '../components/Breadcrumbs'
import './CreateProjectForm.css'

export function CreateProjectForm() {
  const [name, setName] = useState('')
  const [path, setPath] = useState('')
  const [description, setDescription] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  // Required-field errors show after the first submit and clear as the fields get filled.
  const [showErrors, setShowErrors] = useState(false)
  const navigate = useNavigate()

  const nameError = showErrors && !name.trim() ? 'Enter a name for the project.' : ''
  const pathError = showErrors && !path.trim() ? 'Enter the path of the playground directory.' : ''

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!name.trim() || !path.trim()) {
      setShowErrors(true)
      document.getElementById(name.trim() ? 'proj-path' : 'proj-name')?.focus()
      return
    }
    setError('')
    setSubmitting(true)
    try {
      const res = await fetch(`http://${process.env.OTTO_NODE_ADDR}/projects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, path, ...(description && { description }) }),
      })
      if (!res.ok) {
        const body = await res.json()
        throw new Error(body.error || `HTTP ${res.status}`)
      }
      const data = await res.json()
      navigate(`/projects/${data.project_id}`)
    } catch (err: any) {
      // fetch rejects with a TypeError when the backend can't be reached at all.
      setError(
        err instanceof TypeError
          ? `The backend on ${process.env.OTTO_NODE_ADDR} may be down.`
          : err.message || 'Failed to create project',
      )
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="page page-narrow">
      <header className="page-header">
        <Breadcrumbs items={[{ label: 'Projects', to: '/' }]} />
        <div className="page-header-row">
          <div className="page-heading">
            <h1 className="page-title">New project</h1>
            <p className="page-subtitle">A project scopes agents and workflows to a playground directory.</p>
          </div>
        </div>
      </header>

      <form className="form" onSubmit={handleSubmit} noValidate>
        <div className="field">
          <label className="field-label" htmlFor="proj-name">
            Name <span className="field-required" aria-hidden="true">*</span>
          </label>
          <input
            id="proj-name"
            className="input"
            type="text"
            placeholder="e.g. My Code Assistant"
            value={name}
            onChange={e => setName(e.target.value)}
            aria-invalid={nameError ? true : undefined}
            aria-describedby={nameError ? 'proj-name-error' : undefined}
            autoFocus
            required
          />
          {nameError && <p id="proj-name-error" className="field-error">{nameError}</p>}
        </div>

        <div className="field">
          <label className="field-label" htmlFor="proj-path">
            Playground directory <span className="field-required" aria-hidden="true">*</span>
          </label>
          <input
            id="proj-path"
            className="input input-mono"
            type="text"
            placeholder="/path/to/your/repo"
            value={path}
            onChange={e => setPath(e.target.value)}
            spellCheck={false}
            aria-invalid={pathError ? true : undefined}
            aria-describedby={pathError ? 'proj-path-hint proj-path-error' : 'proj-path-hint'}
            required
          />
          <p id="proj-path-hint" className="field-hint">
            Absolute path. Every agent created in this project is scoped to this directory.
          </p>
          {pathError && <p id="proj-path-error" className="field-error">{pathError}</p>}
        </div>

        <div className="field">
          <label className="field-label" htmlFor="proj-description">
            Description <span className="cp-optional">Optional</span>
          </label>
          <textarea
            id="proj-description"
            className="textarea"
            rows={3}
            placeholder="What is this project for?"
            value={description}
            onChange={e => setDescription(e.target.value)}
          />
        </div>

        {error && (
          <div className="callout callout-danger" role="alert">
            <CircleAlert aria-hidden="true" />
            <span>
              <strong>Couldn't create the project.</strong> {error}
            </span>
          </div>
        )}

        <div className="form-actions">
          <button type="button" className="btn" onClick={() => navigate('/')}>
            Cancel
          </button>
          <button
            type="submit"
            className={`btn btn-primary${submitting ? ' is-loading' : ''}`}
            disabled={submitting}
          >
            {submitting ? 'Creating project…' : 'Create project'}
          </button>
        </div>
      </form>
    </div>
  )
}
