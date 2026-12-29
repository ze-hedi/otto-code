import { VersionsPopup } from './VersionsPopup'

/** The version tree of one agent: what changed in each edit, with view and restore. */
export function AgentVersionsPopup({ agentId, agentName, onClose, onRestored }: {
  agentId: string
  agentName: string
  onClose: () => void
  onRestored: (doc: unknown) => void
}) {
  return (
    <VersionsPopup
      title={agentName}
      baseUrl={`http://${process.env.OTTO_NODE_ADDR}/agents/${agentId}`}
      onClose={onClose}
      onRestored={onRestored}
    />
  )
}
