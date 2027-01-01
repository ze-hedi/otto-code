import { useEffect, useState } from 'react'
import { KnowledgeGraphPage } from './KnowledgeGraphPage'
import { AgentEditor } from './components/AgentEditor'

interface AgentList { files: string[]; models: string[] }
interface AgentFile { content: string; revision: string }

async function request<T>(file = '', init?: RequestInit): Promise<T> {
  const response = await fetch('/api/agents/' + encodeURIComponent(file), {
    ...init,
    headers: { 'X-Meri-Code': 'webview', ...init?.headers },
  })
  const data = await response.json()
  if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`)
  return data
}

const icons = {
  graph: 'M8 6a3 3 0 1 1-6 0 3 3 0 1 1 6 0M22 6a3 3 0 1 1-6 0 3 3 0 1 1 6 0M15 18a3 3 0 1 1-6 0 3 3 0 1 1 6 0M8 6h8M6.5 9l4 6M17.5 9l-4 6',
  file: 'M9 3H8a3 3 0 0 0-3 3v3a3 3 0 0 1-3 3 3 3 0 0 1 3 3v3a3 3 0 0 0 3 3h1M15 3h1a3 3 0 0 1 3 3v3a3 3 0 0 0 3 3 3 3 0 0 0-3 3v3a3 3 0 0 1-3 3h-1',
  agents: 'M12 7V3H9M5 7h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2M9 12v3m6-3v3M1 12v3m22-3v3',
  refresh: 'M20 5v6h-6M4 19v-6h6M20 11a8 8 0 0 0-14-4M4 13a8 8 0 0 0 14 4',
  chevron: 'm6 9 6 6 6-6',
  panel: 'M4 3h16a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1M9 3v18',
  folder: 'M3 5a1 1 0 0 1 1-1h5l3 3h8a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1Z',
}

function Icon({ name }: { name: keyof typeof icons }) {
  return <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d={icons[name]} /></svg>
}

export function App() {
  const [collapsed, setCollapsed] = useState(() => window.innerWidth < 760)
  const [expanded, setExpanded] = useState(true)
  const [list, setList] = useState<AgentList>()
  const [listError, setListError] = useState('')
  const [refresh, setRefresh] = useState(0)
  const [file, setFile] = useState<string | null>(null)
  const [original, setOriginal] = useState<AgentFile>()
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [reload, setReload] = useState(0)
  const dirty = !!original && draft !== original.content

  useEffect(() => {
    const controller = new AbortController()
    setListError('')
    request<AgentList>('', { signal: controller.signal }).then(setList).catch(e => {
      if (!controller.signal.aborted) setListError(e.message)
    })
    return () => controller.abort()
  }, [refresh])

  useEffect(() => {
    if (!file) return
    const controller = new AbortController()
    request<AgentFile>(file, { signal: controller.signal }).then(data => {
      setOriginal(data)
      setDraft(data.content)
    }).catch(e => {
      if (!controller.signal.aborted) setError(e.message)
    })
    return () => controller.abort()
  }, [file, reload])

  useEffect(() => {
    if (!dirty) return
    function warn(e: BeforeUnloadEvent) {
      e.preventDefault()
      e.returnValue = true
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  function open(next: string | null, force = false) {
    if (saving || (next === file && !force)) return
    if (dirty && !window.confirm(`Discard unsaved changes to ${file}?`)) return
    setOriginal(undefined)
    setDraft('')
    setSaved(false)
    setError('')
    setFile(next)
    if (force) setReload(n => n + 1)
    if (window.innerWidth < 760) setCollapsed(true)
  }

  async function save() {
    if (!file || !original || saving || !dirty) return
    setSaving(true)
    setError('')
    try {
      const { revision } = await request<Pick<AgentFile, 'revision'>>(file, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'If-Match': original.revision },
        body: draft,
      })
      setOriginal({ content: draft, revision })
      setSaved(true)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Save failed.')
    } finally {
      setSaving(false)
    }
  }

  const toggle = collapsed ? 'Show navigation' : 'Hide navigation'
  return (
    <div className="workspace">
      <nav className={collapsed ? 'navigation compact' : 'navigation'} aria-label="Workspace">
        <div className="nav-brand">
          {!collapsed && <><img src="/favicon.svg" width="23" height="23" alt="" />meri-code</>}
          <button title={toggle} aria-label={toggle} onClick={() => setCollapsed(!collapsed)}><Icon name="panel" /></button>
        </div>
        <button className="nav-link" title="Knowledge Graph" aria-label="Knowledge Graph"
          aria-current={!file ? 'page' : undefined} onClick={() => open(null)}>
          <Icon name="graph" />{!collapsed && 'Knowledge Graph'}
        </button>
        <div className="nav-agents">
          <button className="nav-link" title="Agents" aria-label="Agents" aria-expanded={!collapsed && expanded}
            onClick={() => { setCollapsed(false); setExpanded(collapsed || !expanded) }}>
            <Icon name="agents" />{!collapsed && <>Agents<Icon name="chevron" /></>}
          </button>
          {!collapsed && <button title="Refresh agent list" aria-label="Refresh agent list"
            onClick={() => { setExpanded(true); setRefresh(n => n + 1) }}><Icon name="refresh" /></button>}
        </div>
        {!collapsed && expanded && (
          <div className="nav-files">
            {listError && <p role="alert">{listError}</p>}
            {!list && !listError && <p>Loading…</p>}
            {list?.files.length === 0 && <p>No JSON files in agents-cards/</p>}
            {list?.files.map(name => (
              <button className="nav-link" key={name} title={name} aria-current={file === name ? 'page' : undefined}
                onClick={() => open(name)}>
                <Icon name="file" /><span>{name}</span>{file === name && dirty && <i aria-label="Unsaved changes" />}
              </button>
            ))}
          </div>
        )}
        {!collapsed && <div className="nav-repo" title={__OTTO_REPO__}>
          <Icon name="folder" /><span>{__OTTO_REPO__.split(/[/\\]/).filter(Boolean).pop() || __OTTO_REPO__}</span>
        </div>}
      </nav>
      <main className="workspace-main">
        <KnowledgeGraphPage active={!file} />
        {file && (original ? (
          <AgentEditor file={file} models={list?.models ?? []} draft={draft} dirty={dirty} saving={saving}
            saved={saved} error={error} onSave={save} onReload={() => open(file, true)}
            onEdit={value => { setDraft(value); setError(''); setSaved(false) }} />
        ) : (
          <div className="agent-loading">
            {error ? <><p role="alert">{error}</p><button onClick={() => open(file, true)}>Retry</button></> : 'Loading agent…'}
          </div>
        ))}
      </main>
    </div>
  )
}
