import { useEffect, useState } from 'react'
import '../styles/AgentEditor.css'

interface Props {
  file: string
  models: string[]
  draft: string
  dirty: boolean
  saving: boolean
  saved: boolean
  error: string
  onSave: () => void
  onReload: () => void
  onEdit: (content: string) => void
}

interface Fields {
  name?: string
  model?: string
  description?: string
  systemPrompt?: string
}

function hasFields(value: unknown): value is Fields {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const fields = value as Record<string, unknown>
  return ['name', 'model', 'description', 'systemPrompt'].every(key =>
    fields[key] === undefined || typeof fields[key] === 'string')
}

// Invalid files can still be opened and repaired in the JSON tab.
function parseDraft(text: string) {
  try {
    const card = JSON.parse(text)
    const children = card?.subagents
    if (!hasFields(card) || (children !== undefined && (!Array.isArray(children) || !children.every(hasFields)))) {
      return { error: 'Check the agent and subagent fields in JSON.' }
    }
    return { card, children: (children ?? []) as Fields[] }
  } catch (e) {
    return { error: e instanceof Error ? e.message : 'Invalid JSON.' }
  }
}

export function AgentEditor({ file, models, draft, dirty, saving, saved, error, onSave, onReload, onEdit }: Props) {
  const { card, children, error: parseError } = parseDraft(draft)
  const [json, setJson] = useState(!card)
  const [index, setIndex] = useState(-1)
  const fields = children?.[index] ?? card

  useEffect(() => {
    function saveShortcut(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        if (!parseError) onSave()
      }
    }
    window.addEventListener('keydown', saveShortcut)
    return () => window.removeEventListener('keydown', saveShortcut)
  }, [onSave, parseError])

  function update(key: 'description' | 'model' | 'systemPrompt', value: string) {
    if (!fields) return
    if (key === 'description' && !value) delete fields.description
    else fields[key] = value
    onEdit(JSON.stringify(card, null, 2) + '\n')
  }

  return (
    <section className="agent-editor" aria-label="Agent editor">
      <header className="agent-header">
        <h1 title={file}><span>agents-cards / </span>{file}</h1>
        <span className="agent-status" role="status">{saving ? 'Saving…' : dirty ? 'Unsaved changes' : saved ? 'Saved' : ''}</span>
        <button disabled={saving} onClick={onReload} title="Reload from disk">Reload</button>
        <button className="agent-save" disabled={saving || !dirty || !!parseError} onClick={onSave} title="Save changes (Ctrl or ⌘ + S)">Save</button>
      </header>
      <div className="agent-toolbar">
        <div className="agent-tabs" role="group" aria-label="Editor mode">
          <button aria-pressed={!json} disabled={!card} onClick={() => setJson(false)}>Settings</button>
          <button aria-pressed={json} onClick={() => setJson(true)}>JSON</button>
        </div>
        {!json && !!children?.length && (
          <select aria-label="Agent or subagent" value={children[index] ? index : -1} onChange={e => setIndex(Number(e.target.value))}>
            <option value={-1}>Main agent</option>
            <optgroup label="Subagents">
              {children.map((child, i) => <option key={i} value={i}>{child.name || `Subagent ${i + 1}`}</option>)}
            </optgroup>
          </select>
        )}
      </div>
      {(error || parseError) && <p className="agent-error" role="alert">{error || parseError}</p>}
      {json || !fields ? (
        <textarea className="agent-json" value={draft} aria-label="Agent JSON" spellCheck={false} readOnly={saving}
          onChange={e => onEdit(e.target.value)} />
      ) : (
        <div className="agent-form" key={index}>
          <div className="agent-fields">
            <label>Model
              <input list="agent-models" value={fields.model ?? ''} readOnly={saving} spellCheck={false}
                onChange={e => update('model', e.target.value)} placeholder="provider/model" />
            </label>
            <datalist id="agent-models">
              {models.map(model => <option value={model} key={model} />)}
            </datalist>
            <label>Description
              <textarea rows={3} value={fields.description ?? ''} readOnly={saving}
                onChange={e => update('description', e.target.value)} />
            </label>
            <label>System prompt
              <textarea rows={12} value={fields.systemPrompt ?? ''} readOnly={saving} spellCheck={false}
                onChange={e => update('systemPrompt', e.target.value)} />
            </label>
            <p>Edit tools, permissions and other settings in the JSON tab.</p>
          </div>
        </div>
      )}
    </section>
  )
}
