import { Routes, Route, Navigate, useParams } from 'react-router-dom'
import { ProjectsPage } from './pages/ProjectsPage'
import { CreateProjectForm } from './pages/CreateProjectForm'
import { ProjectHomePage } from './pages/ProjectHomePage'
import { AgentsListPage } from './pages/AgentsListPage'
import { CreateAgentForm } from './pages/CreateAgentForm'
import { EditAgentForm } from './pages/EditAgentForm'
import { TitleAgentForm } from './pages/TitleAgentForm'
import { ChatPage } from './pages/ChatPage'
import { ObservabilityPage } from './pages/ObservabilityPage'
import { TaxonomyPage } from './pages/TaxonomyPage'
import { TaxonomyResultsPage } from './pages/TaxonomyResultsPage'
import { SignalsPage } from './pages/SignalsPage'
import { WorkflowsListPage } from './pages/WorkflowsListPage'
import { WorkflowPage } from './pages/WorkflowPage'
import { DashboardsPage } from './pages/DashboardsPage'
import { DashboardDetailPage } from './pages/DashboardDetailPage'
import { KnowledgeGraphPage } from './pages/KnowledgeGraphPage'
import { BendersPage } from './pages/BendersPage'
import { SettingsPage } from './pages/SettingsPage'
import { Sidebar } from './components/Sidebar'
import { RuntimeGate } from './components/RuntimeGate'
import './App.css'

function WorkflowRedirect() {
  const { projectId } = useParams()
  return <Navigate to={`/projects/${projectId}/workflows`} replace />
}

function App() {
  return (
    <div className="app-shell">
      <Sidebar />
      <div className="app-main">
      <div className="app">
      <Routes>
        <Route path="/" element={<ProjectsPage />} />
        <Route path="/projects/new" element={<CreateProjectForm />} />
        <Route path="/projects/:projectId" element={<RuntimeGate />}>
          <Route index element={<ProjectHomePage />} />
          <Route path="/projects/:projectId/agents" element={<AgentsListPage />} />
          <Route path="/projects/:projectId/create" element={<CreateAgentForm />} />
          <Route path="/projects/:projectId/agents/:agentId/edit" element={<EditAgentForm />} />
          <Route path="/projects/:projectId/agents/:agentId/observability" element={<ObservabilityPage />} />
          <Route path="/projects/:projectId/agents/:agentId/taxonomy" element={<TaxonomyPage />} />
          <Route path="/projects/:projectId/agents/:agentId/taxonomy/results" element={<TaxonomyResultsPage />} />
          <Route path="/projects/:projectId/agents/:agentId/signals" element={<SignalsPage />} />
          <Route path="/projects/:projectId/agents/:agentId/title-agent" element={<TitleAgentForm />} />
          <Route path="/projects/:projectId/chat/:agentId" element={<ChatPage />} />
          <Route path="/projects/:projectId/knowledge-graph" element={<KnowledgeGraphPage />} />
          <Route path="/projects/:projectId/benders" element={<BendersPage />} />
          <Route path="/projects/:projectId/workflow" element={<WorkflowRedirect />} />
          <Route path="/projects/:projectId/workflows" element={<WorkflowsListPage />} />
          <Route path="/projects/:projectId/workflows/:workflowId" element={<WorkflowPage />} />
        </Route>
        <Route path="/dashboards" element={<DashboardsPage />} />
        <Route path="/dashboards/:dashboardId" element={<DashboardDetailPage />} />
        <Route path="/settings" element={<SettingsPage />} />
      </Routes>
      </div>
      </div>
    </div>
  )
}

export default App
