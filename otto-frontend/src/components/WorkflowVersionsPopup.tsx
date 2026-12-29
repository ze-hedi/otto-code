import { VersionsPopup, OpRow } from './VersionsPopup'
import type { Config, Details, Version } from './VersionsPopup'

interface Schema {
  components: { id: string; type: string; x: number; y: number }[]
  connections: { from: string; fromSide: string; to: string; toSide: string }[]
}

type Line = { kind: 'add' | 'del' | 'same'; text: string }

function schemaOf(config: Config | null): Schema {
  const s = config?.schema as Schema | undefined
  return { components: s?.components ?? [], connections: s?.connections ?? [] }
}

/** The graph changes between two versions, in words: nodes and links added or removed, nodes moved. */
function graphChanges(before: Schema, after: Schema, nameOf: (id: string) => string): Line[] {
  const lines: Line[] = []
  const was = new Map(before.components.map(c => [c.id, c]))
  const now = new Map(after.components.map(c => [c.id, c]))
  for (const c of after.components) if (!was.has(c.id)) lines.push({ kind: 'add', text: nameOf(c.id) })
  for (const c of before.components) if (!now.has(c.id)) lines.push({ kind: 'del', text: nameOf(c.id) })

  const link = (c: Schema['connections'][number]) => `${nameOf(c.from)} → ${nameOf(c.to)}`
  const wasLinks = new Set(before.connections.map(link))
  const nowLinks = new Set(after.connections.map(link))
  for (const l of nowLinks) if (!wasLinks.has(l)) lines.push({ kind: 'add', text: `link ${l}` })
  for (const l of wasLinks) if (!nowLinks.has(l)) lines.push({ kind: 'del', text: `link ${l}` })

  const moved = after.components.filter(c => {
    const old = was.get(c.id)
    return old && (old.x !== c.x || old.y !== c.y)
  })
  if (moved.length > 0) lines.push({ kind: 'same', text: `moved ${moved.map(c => nameOf(c.id)).join(', ')}` })
  // Only the handles a link attaches to changed
  if (lines.length === 0) lines.push({ kind: 'same', text: 'layout changed' })
  return lines
}

/** The version tree of one workflow. `nameOf` turns a node id (agent id or interface type) into a label. */
export function WorkflowVersionsPopup({ workflowId, workflowName, nameOf, onClose, onRestored }: {
  workflowId: string
  workflowName: string
  nameOf: (id: string) => string
  onClose: () => void
  onRestored: (doc: unknown) => void
}) {
  const renderDetails = (v: Version, d: Details) => {
    const schemaChanged = v.ops!.some(op => op.path[0] === 'schema')
    return (
      <>
        {schemaChanged && (
          <div className="version-op">
            <span className="version-op-path">graph</span>
            {graphChanges(schemaOf(d.before), schemaOf(d.after), nameOf).map((l, i) => (
              <div key={i} className={`diff-${l.kind}`}>
                {l.kind === 'add' ? '+ ' : l.kind === 'del' ? '− ' : ''}{l.text}
              </div>
            ))}
          </div>
        )}
        {v.ops!.filter(op => op.path[0] !== 'schema').map((op, i) => <OpRow key={i} op={op} details={d} />)}
      </>
    )
  }

  return (
    <VersionsPopup
      title={workflowName}
      baseUrl={`http://${process.env.OTTO_NODE_ADDR}/workflow-store/${workflowId}`}
      onClose={onClose}
      onRestored={onRestored}
      renderDetails={renderDetails}
    />
  )
}
