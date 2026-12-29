import { useEffect, useState } from 'react'

const API = `http://${process.env.OTTO_NODE_ADDR}`

export interface ProjectInfo {
  project_id: string
  name: string
  path: string
  description?: string
}

// The project behind an id, for breadcrumbs and headers. There is no GET /projects/:id, so this
// reads the list. null while loading or when the id matches no project.
export function useProject(projectId: string | undefined): ProjectInfo | null {
  const [project, setProject] = useState<ProjectInfo | null>(null)

  useEffect(() => {
    if (!projectId) return
    let cancelled = false
    fetch(`${API}/projects`)
      .then((r) => (r.ok ? r.json() : []))
      .then((list) => {
        if (cancelled) return
        const found = Array.isArray(list)
          ? list.find((p: ProjectInfo) => p.project_id === projectId)
          : undefined
        setProject(found ?? null)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [projectId])

  return project
}

// An agent's display name, for breadcrumbs. null while loading or when the fetch fails.
export function useAgentName(agentId: string | undefined): string | null {
  const [name, setName] = useState<string | null>(null)

  useEffect(() => {
    if (!agentId) return
    let cancelled = false
    fetch(`${API}/agents/${agentId}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((doc) => {
        if (!cancelled) setName(doc?.config?.name ?? null)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [agentId])

  return name
}
