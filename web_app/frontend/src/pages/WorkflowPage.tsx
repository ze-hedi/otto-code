import { useState, useRef, useCallback, useEffect } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { WorkflowChatPanel } from './WorkflowChatPanel';
import { AgentFormContent } from '../components/AgentFormContent';
import type { AgentFormData } from '../components/AgentFormContent';
import { InterfaceFormContent } from '../components/InterfaceFormContent';
import type { InterfaceConfigData } from '../components/InterfaceFormContent';
import { WorkflowVersionsPopup } from '../components/WorkflowVersionsPopup';
import './WorkflowPage.css';

/* ── Types ─────────────────────────────────────────── */

type HandleSide = 'left' | 'right' | 'top' | 'bottom';

interface AgentItem {
  id: string;
  name: string;
  icon: string;
  model: string;
}

interface WorkflowNode {
  id: string;
  type: 'agent' | 'interface';
  x: number;
  y: number;
  agentId: string;
  agentName: string;
  agentIcon: string;
}

interface Connection {
  from: string;
  fromSide: HandleSide;
  to: string;
  toSide: HandleSide;
}

/* ── Hardcoded agents ──────────────────────────────── */

// Agents are fetched from the backend (see useEffect below)

interface InterfaceItem {
  id: string;
  name: string;
  linkType: string;
  icon: string;
}

const INTERFACES: InterfaceItem[] = [
  { id: 'delegate',    name: 'Delegate',    linkType: 'One → Many', icon: '🔀' },
  { id: 'forward',     name: 'Forward',     linkType: 'One → One',  icon: '➡️' },
  { id: 'accumulate',  name: 'Accumulate',  linkType: 'Many → One', icon: '🔃' },
  { id: 'route',       name: 'Route',       linkType: 'One → One*', icon: '🔂' },
];

/* ── Constants ─────────────────────────────────────── */

const NODE_W = 180;
const NODE_H = 68;
const IFACE_SIZE = 56;

/* ── Bezier path util ──────────────────────────────── */

function getHandlePos(node: WorkflowNode, side: HandleSide) {
  const w = node.type === 'interface' ? IFACE_SIZE : NODE_W;
  const h = node.type === 'interface' ? IFACE_SIZE : NODE_H;
  const cx = node.x + w / 2;
  const cy = node.y + h / 2;
  switch (side) {
    case 'left':   return { x: node.x,      y: cy };
    case 'right':  return { x: node.x + w,  y: cy };
    case 'top':    return { x: cx,           y: node.y };
    case 'bottom': return { x: cx,           y: node.y + h };
  }
}

function bezierPath(
  x1: number, y1: number, x2: number, y2: number,
  fromSide: HandleSide = 'right', toSide: HandleSide = 'left',
) {
  const dx = Math.abs(x2 - x1) * 0.5 + 30;
  const dy = Math.abs(y2 - y1) * 0.5 + 30;
  let c1x = x1, c1y = y1, c2x = x2, c2y = y2;
  switch (fromSide) {
    case 'right':  c1x = x1 + dx; break;
    case 'left':   c1x = x1 - dx; break;
    case 'bottom': c1y = y1 + dy; break;
    case 'top':    c1y = y1 - dy; break;
  }
  switch (toSide) {
    case 'left':   c2x = x2 - dx; break;
    case 'right':  c2x = x2 + dx; break;
    case 'top':    c2y = y2 - dy; break;
    case 'bottom': c2y = y2 + dy; break;
  }
  return `M${x1},${y1} C${c1x},${c1y} ${c2x},${c2y} ${x2},${y2}`;
}

/** Canvas nodes and connections for a stored schema. Agents not in `agents` were deleted since. */
function canvasFromSchema(schema: any, agents: AgentItem[]): { nodes: WorkflowNode[]; connections: Connection[] } {
  const components: { id: string; type: string; x: number; y: number }[] = schema?.components ?? [];
  const conns: { from: string; fromSide: string; to: string; toSide: string }[] = schema?.connections ?? [];

  const nodes: WorkflowNode[] = components.map(c => {
    if (c.type === 'interface') {
      const iface = INTERFACES.find(i => i.id === c.id);
      return { id: generateId(), type: 'interface' as const, x: c.x, y: c.y, agentId: c.id, agentName: iface?.name ?? c.id, agentIcon: iface?.icon ?? '⬡' };
    }
    const agentItem = agents.find(a => a.id === c.id);
    return { id: generateId(), type: 'agent' as const, x: c.x, y: c.y, agentId: c.id, agentName: agentItem?.name ?? DELETED_AGENT, agentIcon: agentItem?.icon ?? '\u{1F916}' };
  });

  const agentIdToNodeId = new Map(nodes.map(n => [n.agentId, n.id]));
  const connections: Connection[] = conns.map(c => ({
    from: agentIdToNodeId.get(c.from) ?? c.from,
    fromSide: c.fromSide as HandleSide,
    to: agentIdToNodeId.get(c.to) ?? c.to,
    toSide: c.toSide as HandleSide,
  }));
  return { nodes, connections };
}

const DELETED_AGENT = 'Deleted agent';

function generateId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

/* ── Component ─────────────────────────────────────── */

export function WorkflowPage() {
  const navigate = useNavigate();
  const { projectId, workflowId } = useParams<{ projectId: string; workflowId: string }>();

  const [agents, setAgents] = useState<AgentItem[]>([]);
  const [nodes, setNodes] = useState<WorkflowNode[]>([]);
  const [connections, setConnections] = useState<Connection[]>([]);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [errorPopup, setErrorPopup] = useState<string | null>(null);
  const [compiled, setCompiled] = useState(false);
  const [showGuardrailsModal, setShowGuardrailsModal] = useState(false);
  const [chatAgentId, setChatAgentId] = useState<string | null>(null);

  const [workflowName, setWorkflowName] = useState<string>('');
  const [projectPath, setProjectPath] = useState<string | undefined>(undefined);
  const [showCreateAgentModal, setShowCreateAgentModal] = useState(false);
  const [viewAgentData, setViewAgentData] = useState<{ name: string; data: AgentFormData } | null>(null);

  const [interfaceConfigs, setInterfaceConfigs] = useState<Record<string, InterfaceConfigData>>({});
  const [interfaceDefaults, setInterfaceDefaults] = useState<Record<string, InterfaceConfigData>>({});
  const [editingInterface, setEditingInterface] = useState<{ type: string; name: string } | null>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [chatCollapsed, setChatCollapsed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [showVersions, setShowVersions] = useState(false);

  // Session chosen on the workflows list page: a session uuid or "new"
  const [searchParams] = useSearchParams();
  const [sessionParam, setSessionParam] = useState<string>(searchParams.get('session') ?? 'new');

  // Load project path, build AgentsStorage, then restore active workflow if any
  useEffect(() => {
    const load = async () => {
      let playground: string | undefined;
      if (projectId) {
        try {
          const res = await fetch(`http://${process.env.OTTO_NODE_ADDR}/projects`);
          const projects: { project_id: string; path: string }[] = res.ok ? await res.json() : [];
          const found = projects.find(p => p.project_id === projectId);
          playground = found?.path;
          setProjectPath(playground);
        } catch {}
      }

      // Load interface defaults
      try {
        const defRes = await fetch(`http://${process.env.OTTO_NODE_ADDR}/workflows/interface-defaults`);
        if (defRes.ok) setInterfaceDefaults(await defRes.json());
      } catch {}

      let loadedAgents: AgentItem[] = [];
      try {
        const res = await fetch(`http://${process.env.OTTO_NODE_ADDR}/projects/${projectId}/workflows/agents`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(playground ? { playground } : {}),
        });
        const list: any[] = res.ok ? await res.json() : [];
        loadedAgents = list.map(a => ({
          id: a.id,
          name: a.name,
          icon: '\u{1F916}',
          model: a.model,
        }));
        setAgents(loadedAgents);
      } catch (err) {
        console.error('Failed to fetch agents:', err);
      }

      // Load the workflow selected in the URL
      if (workflowId) {
        try {
          const res = await fetch(`http://${process.env.OTTO_NODE_ADDR}/workflow-store/${workflowId}`);
          if (!res.ok) {
            navigate(projectId ? `/projects/${projectId}/workflows` : '/');
            return;
          }
          const wf = await res.json();
          const { nodes: restoredNodes, connections: restoredConns } = canvasFromSchema(wf.schema, loadedAgents);

          setNodes(restoredNodes);
          setConnections(restoredConns);
          setWorkflowName(wf.name);
          if (wf.interfaceConfigs) setInterfaceConfigs(wf.interfaceConfigs);

          // Check if the workflow is already compiled (e.g. navigated away and back)
          try {
            const statusRes = await fetch(`http://${process.env.OTTO_NODE_ADDR}/projects/${projectId}/workflows/status`);
            const status = statusRes.ok ? await statusRes.json() : { compiled: false, busy: false };
            if (status.compiled) {
              // Already compiled — skip guardrails modal, go straight to chat
              setCompiled(true);
              const firstAgentId = restoredNodes.find(n => n.type === 'agent')?.agentId;
              if (firstAgentId) setChatAgentId(firstAgentId);
            } else if (restoredNodes.length > 0) {
              setTimeout(() => setShowGuardrailsModal(true), 50);
            }
          } catch {
            // Fallback: show guardrails modal as before
            if (restoredNodes.length > 0) setTimeout(() => setShowGuardrailsModal(true), 50);
          }
        } catch {
          navigate(projectId ? `/projects/${projectId}/workflows` : '/');
        }
      }
    };
    load();
  }, [projectId, workflowId]);

  // Viewport pan & zoom
  const [view, setView] = useState({ x: 0, y: 0, scale: 1 });
  const viewRef = useRef(view);
  useEffect(() => { viewRef.current = view; }, [view]);
  const isPanning = useRef(false);
  const panStart = useRef({ x: 0, y: 0 });

  // Node dragging + click detection
  const dragging = useRef<{ nodeId: string; offsetX: number; offsetY: number } | null>(null);
  const mouseDownPos = useRef<{ x: number; y: number; nodeId: string; agentId: string; agentName: string; type: string } | null>(null);

  // Connection dragging (handle drag-to-connect)
  const svgRef = useRef<SVGSVGElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const nodesRef = useRef(nodes);
  useEffect(() => { nodesRef.current = nodes; }, [nodes]);
  const linkingRef = useRef<{ fromNodeId: string; fromSide: HandleSide } | null>(null);

  /* ── Sidebar drag ────────────────────────────────── */

  function onDragStart(e: React.DragEvent, agent: AgentItem) {
    e.dataTransfer.setData('application/json', JSON.stringify(agent));
    e.dataTransfer.effectAllowed = 'copy';
  }

  function onCanvasDrop(e: React.DragEvent) {
    e.preventDefault();
    const raw = e.dataTransfer.getData('application/json');
    if (!raw) return;
    const data = JSON.parse(raw);
    const rect = e.currentTarget.getBoundingClientRect();

    if (data.type === 'interface') {
      const x = (e.clientX - rect.left - view.x) / view.scale - IFACE_SIZE / 2;
      const y = (e.clientY - rect.top - view.y) / view.scale - IFACE_SIZE / 2;
      setNodes(prev => [...prev, {
        id: generateId(),
        type: 'interface',
        x, y,
        agentId: data.id,
        agentName: data.name,
        agentIcon: data.icon,
      }]);
    } else {
      const x = (e.clientX - rect.left - view.x) / view.scale - NODE_W / 2;
      const y = (e.clientY - rect.top - view.y) / view.scale - NODE_H / 2;
      setNodes(prev => [...prev, {
        id: generateId(),
        type: 'agent',
        x, y,
        agentId: data.id,
        agentName: data.name,
        agentIcon: data.icon,
      }]);
    }
  }

  /* ── Canvas pan & zoom ───────────────────────────── */

  function onWheel(e: React.WheelEvent) {
    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const factor = e.deltaY < 0 ? 1.1 : 0.9;

    setView(v => {
      const newScale = Math.min(3, Math.max(0.15, v.scale * factor));
      return {
        scale: newScale,
        x: mx - (mx - v.x) * (newScale / v.scale),
        y: my - (my - v.y) * (newScale / v.scale),
      };
    });
  }

  function onCanvasMouseDown(e: React.MouseEvent) {
    if (e.target === e.currentTarget || (e.target as HTMLElement).classList.contains('wf-viewport')) {
      isPanning.current = true;
      panStart.current = { x: e.clientX - view.x, y: e.clientY - view.y };
      setSelectedNodeId(null);
    }
  }

  const onCanvasMouseMove = useCallback((e: React.MouseEvent) => {
    if (isPanning.current) {
      setView(v => ({ ...v, x: e.clientX - panStart.current.x, y: e.clientY - panStart.current.y }));
    }
    const drag = dragging.current;
    if (drag) {
      const v = viewRef.current;
      const rect = e.currentTarget.getBoundingClientRect();
      const x = (e.clientX - rect.left - v.x) / v.scale - drag.offsetX;
      const y = (e.clientY - rect.top - v.y) / v.scale - drag.offsetY;
      const nodeId = drag.nodeId;
      setNodes(prev => prev.map(n => n.id === nodeId ? { ...n, x, y } : n));
    }
  }, []);

  function onCanvasMouseUp() {
    isPanning.current = false;
    dragging.current = null;
  }

  /* ── Handle drag-to-connect ────────────────────────── */

  function onHandleMouseDown(e: React.MouseEvent, nodeId: string, side: HandleSide) {
    e.stopPropagation();
    e.preventDefault();

    const linking = { fromNodeId: nodeId, fromSide: side };
    linkingRef.current = linking;

    // Create temp dashed line in SVG
    const svg = svgRef.current;
    if (!svg) return;
    const tempLine = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    tempLine.setAttribute('class', 'wf-arrow wf-arrow-temp');
    tempLine.setAttribute('stroke-dasharray', '5,4');
    tempLine.setAttribute('marker-end', 'url(#arrow)');
    svg.appendChild(tempLine);

    const sourceNode = nodesRef.current.find(n => n.id === nodeId);
    if (!sourceNode) return;
    const fromPos = getHandlePos(sourceNode, side);

    function onMouseMove(ev: MouseEvent) {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const v = viewRef.current;
      const canvasRect = canvas.getBoundingClientRect();
      const tx = (ev.clientX - canvasRect.left - v.x) / v.scale;
      const ty = (ev.clientY - canvasRect.top - v.y) / v.scale;
      // Recompute source pos in case node moved
      const srcNode = nodesRef.current.find(n => n.id === linking.fromNodeId);
      if (!srcNode) return;
      const fp = getHandlePos(srcNode, linking.fromSide);
      tempLine.setAttribute('d', bezierPath(fp.x, fp.y, tx, ty, linking.fromSide, 'left'));
    }

    function onMouseUp(ev: MouseEvent) {
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
      linkingRef.current = null;

      // Remove temp line
      tempLine.remove();

      // Find target handle under cursor
      const el = document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null;
      if (!el) return;
      const handle = el.closest('.wf-handle') as HTMLElement | null;
      if (!handle) return;
      const toNodeId = handle.getAttribute('data-node-id');
      const toSide = handle.getAttribute('data-side') as HandleSide | null;
      if (!toNodeId || !toSide || toNodeId === nodeId) return;

      setConnections(prev => [...prev, {
        from: nodeId, fromSide: side,
        to: toNodeId, toSide,
      }]);
    }

    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
  }

  /* ── Node interactions ───────────────────────────── */

  function onNodeMouseDown(e: React.MouseEvent, node: WorkflowNode) {
    e.stopPropagation();
    setSelectedNodeId(node.id);
    mouseDownPos.current = { x: e.clientX, y: e.clientY, nodeId: node.id, agentId: node.agentId, agentName: node.agentName, type: node.type };
    const canvas = canvasRef.current;
    if (!canvas) return;
    const canvasRect = canvas.getBoundingClientRect();
    const mx = (e.clientX - canvasRect.left - view.x) / view.scale;
    const my = (e.clientY - canvasRect.top - view.y) / view.scale;
    dragging.current = { nodeId: node.id, offsetX: mx - node.x, offsetY: my - node.y };
  }

  async function onNodeMouseUp(e: React.MouseEvent) {
    const start = mouseDownPos.current;
    mouseDownPos.current = null;
    if (!start) return;
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    if (Math.abs(dx) >= 5 || Math.abs(dy) >= 5) return;

    if (start.type === 'agent') {
      try {
        const res = await fetch(`http://${process.env.OTTO_NODE_ADDR}/agents/${start.agentId}`);
        if (!res.ok) return;
        const doc = await res.json();
        setViewAgentData({ name: start.agentName, data: doc.config as AgentFormData });
      } catch {}
    } else if (start.type === 'interface') {
      setEditingInterface({ type: start.agentId, name: start.agentName });
    }
  }

  function deleteNode(id: string) {
    setNodes(prev => prev.filter(n => n.id !== id));
    setConnections(prev => prev.filter(c => c.from !== id && c.to !== id));
    if (selectedNodeId === id) setSelectedNodeId(null);
  }

  function buildSchema() {
    return {
      components: nodes.map(n => ({
        id: n.agentId,
        type: n.type,
        x: Math.round(n.x),
        y: Math.round(n.y),
      })),
      connections: connections.map(c => {
        const fromNode = nodes.find(n => n.id === c.from);
        const toNode = nodes.find(n => n.id === c.to);
        return {
          from: fromNode?.agentId ?? c.from,
          fromSide: c.fromSide,
          to: toNode?.agentId ?? c.to,
          toSide: c.toSide,
        };
      }),
    };
  }

  /** After the guardrails choice, compile with the session picked on the list page. */
  async function handlePostGuardrails(guardrailsOnInterfaces: boolean) {
    setShowGuardrailsModal(false);
    await compileWorkflow(guardrailsOnInterfaces);
  }

  /** Saves the graph and interface configs as a new version (none when nothing changed). */
  async function saveWorkflow(): Promise<boolean> {
    if (!workflowId) return true;
    setSaving(true);
    try {
      const res = await fetch(`http://${process.env.OTTO_NODE_ADDR}/workflow-store/${workflowId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ schema: buildSchema(), interfaceConfigs }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setErrorPopup(data.error ?? `Save failed (${res.status})`);
        return false;
      }
      return true;
    } catch (err: any) {
      setErrorPopup(err?.message ?? 'Network error');
      return false;
    } finally {
      setSaving(false);
    }
  }

  /** Shows a restored version on the canvas; it has to be compiled again to run. */
  function applyRestored(doc: any) {
    const restored = canvasFromSchema(doc.schema, agents);
    setNodes(restored.nodes);
    setConnections(restored.connections);
    setSelectedNodeId(null);
    setWorkflowName(doc.name);
    setInterfaceConfigs(doc.interfaceConfigs ?? {});
    setCompiled(false);
    setChatAgentId(null);
  }

  function nodeName(id: string): string {
    return agents.find(a => a.id === id)?.name ?? INTERFACES.find(i => i.id === id)?.name ?? DELETED_AGENT;
  }

  async function compileWorkflow(guardrailsOnInterfaces: boolean) {
    const missing = nodes.filter(n => n.type === 'agent' && !agents.some(a => a.id === n.agentId));
    if (missing.length > 0) {
      setErrorPopup(`${missing.length} agent${missing.length > 1 ? 's were' : ' was'} deleted since this version. Remove ${missing.length > 1 ? 'them' : 'it'} from the graph before compiling.`);
      return;
    }
    // The pod reads the saved workflow to record which version a session runs
    if (!(await saveWorkflow())) return;

    const schema = buildSchema();
    const workflowInput = {
      ...schema,
      guardrailsOnInterfaces,
      ...(workflowId ? { workflowId } : {}),
      ...(sessionParam === 'new'
        ? { sessionMode: 'new' }
        : { sessionMode: 'continue', sessionId: sessionParam }),
      ...(projectPath ? { playground: projectPath } : {}),
      ...(Object.keys(interfaceConfigs).length > 0 ? { interfaceConfigs } : {}),
    };
    console.log('workflowInput', workflowInput);

    try {
      const res = await fetch(`http://${process.env.OTTO_NODE_ADDR}/projects/${projectId}/workflows/compile`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(workflowInput),
      });
      const data = await res.json();
      console.log('Compile response:', res.status, JSON.stringify(data));
      if (!res.ok) {
        console.error('Compile error:', data);
        setErrorPopup(data.error ?? data.message ?? JSON.stringify(data));
      } else {
        console.log('Compiled workflow:', data);
        setCompiled(true);
        // Later compiles on this page reuse the session that was just built
        if (data.compiled?.sessionId) setSessionParam(data.compiled.sessionId);
        // Pick the first agent from the first execution level
        const firstAgentId = data.compiled?.executionLevels?.[0]?.agents?.[0];
        if (firstAgentId) setChatAgentId(firstAgentId);
      }
    } catch (err: any) {
      console.error('Failed to compile workflow:', err);
      setErrorPopup(err?.message ?? 'Network error');
    }
  }

  /* ── Render ──────────────────────────────────────── */

  return (
    <div className="wf-page">
      {/* Header */}
      <div className="wf-header">
        <button className="wf-header-btn" onClick={() => navigate(projectId ? `/projects/${projectId}/workflows` : '/')}>&#8592; Back</button>
        <span className="wf-header-title">
          Workflow Builder{workflowName ? ` — ${workflowName}` : ''}
        </span>
        <div className="wf-header-actions">
          {workflowId && (
            <>
              <button className="wf-header-btn" disabled={saving} onClick={saveWorkflow}>
                {saving ? 'Saving...' : 'Save'}
              </button>
              <button className="wf-header-btn" onClick={() => setShowVersions(true)}>
                History
              </button>
            </>
          )}
          <button className="wf-header-btn" onClick={() => setShowGuardrailsModal(true)}>
            Compile
          </button>
          <button
            className="wf-header-btn"
            onClick={() => { setNodes([]); setConnections([]); setSelectedNodeId(null); setCompiled(false); setChatAgentId(null); }}
          >
            Clear
          </button>
        </div>
      </div>

      <div className={`wf-body ${compiled ? 'wf-body-split' : ''}`}>
        <div className={`wf-graph-side ${compiled ? 'wf-graph-side-half' : ''}`}>
        {/* Sidebar */}
        <div className={`wf-sidebar ${sidebarCollapsed ? 'wf-sidebar-collapsed' : ''}`}>
          <button
            className="wf-sidebar-toggle"
            onClick={() => setSidebarCollapsed(c => !c)}
            title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            {sidebarCollapsed ? '▶' : '◀'}
          </button>
          {!sidebarCollapsed && <>
          <div className="wf-sidebar-title">Agents</div>
          <div className="wf-sidebar-list">
            {agents.map(a => (
              <div
                key={a.id}
                className="wf-sidebar-item"
                draggable
                onDragStart={e => onDragStart(e, a)}
              >
                <span className="wf-sidebar-icon">{a.icon}</span>
                <div className="wf-sidebar-info">
                  <span className="wf-sidebar-name">{a.name}</span>
                  <span className="wf-sidebar-model">{a.model}</span>
                </div>
              </div>
            ))}
          </div>

          <button
            className="wf-create-agent-btn"
            onClick={() => setShowCreateAgentModal(true)}
          >
            + Create Agent
          </button>

          <div className="wf-sidebar-title">Interfaces</div>
          <div className="wf-sidebar-list">
            {INTERFACES.map(iface => (
              <div
                key={iface.id}
                className="wf-sidebar-interface"
                draggable
                onDragStart={e => {
                  e.dataTransfer.setData('application/json', JSON.stringify({ ...iface, type: 'interface' }));
                  e.dataTransfer.effectAllowed = 'copy';
                }}
              >
                <span className="wf-sidebar-icon">{iface.icon}</span>
                <div className="wf-sidebar-info">
                  <span className="wf-sidebar-name">{iface.name}</span>
                  <span className="wf-sidebar-model">{iface.linkType}</span>
                </div>
              </div>
            ))}
          </div>
          </>}
        </div>

        {/* Canvas */}
        <div
          ref={canvasRef}
          className="wf-canvas"
          onDrop={onCanvasDrop}
          onDragOver={e => e.preventDefault()}
          onWheel={onWheel}
          onMouseDown={onCanvasMouseDown}
          onMouseMove={onCanvasMouseMove}
          onMouseUp={onCanvasMouseUp}
          onMouseLeave={onCanvasMouseUp}
        >
          {/* SVG connections */}
          <svg ref={svgRef} className="wf-svg" style={{ transform: `translate(${view.x}px,${view.y}px) scale(${view.scale})`, transformOrigin: '0 0' }}>
            <defs>
              <marker id="arrow" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse">
                <path d="M0,0 L10,5 L0,10 Z" fill="var(--accent)" />
              </marker>
            </defs>
            {connections.map((c, i) => {
              const fromNode = nodes.find(n => n.id === c.from);
              const toNode = nodes.find(n => n.id === c.to);
              if (!fromNode || !toNode) return null;
              const p1 = getHandlePos(fromNode, c.fromSide);
              const p2 = getHandlePos(toNode, c.toSide);
              return (
                <path
                  key={i}
                  d={bezierPath(p1.x, p1.y, p2.x, p2.y, c.fromSide, c.toSide)}
                  className="wf-arrow"
                  markerEnd="url(#arrow)"
                  onClick={() => setConnections(prev => prev.filter((_, j) => j !== i))}
                />
              );
            })}
          </svg>

          {/* Nodes */}
          <div className="wf-viewport" style={{ transform: `translate(${view.x}px,${view.y}px) scale(${view.scale})`, transformOrigin: '0 0' }}>
            {nodes.map(node => node.type === 'interface' ? (
              <div
                key={node.id}
                className={`wf-iface-node ${selectedNodeId === node.id ? 'selected' : ''}`}
                style={{ left: node.x, top: node.y, width: IFACE_SIZE, height: IFACE_SIZE, cursor: 'pointer' }}
                onMouseDown={e => onNodeMouseDown(e, node)}
                onMouseUp={onNodeMouseUp}
              >
                <button className="wf-node-delete" onClick={e => { e.stopPropagation(); deleteNode(node.id); }}>x</button>
                <span className="wf-iface-icon">{node.agentIcon}</span>
                <div className="wf-handle wf-handle-left" data-node-id={node.id} data-side="left" onMouseDown={e => onHandleMouseDown(e, node.id, 'left')} />
                <div className="wf-handle wf-handle-right" data-node-id={node.id} data-side="right" onMouseDown={e => onHandleMouseDown(e, node.id, 'right')} />
              </div>
            ) : (
              <div
                key={node.id}
                className={`wf-node ${selectedNodeId === node.id ? 'selected' : ''}`}
                style={{ left: node.x, top: node.y, width: NODE_W, height: NODE_H, cursor: 'pointer' }}
                onMouseDown={e => onNodeMouseDown(e, node)}
                onMouseUp={onNodeMouseUp}
              >
                <button className="wf-node-delete" onClick={e => { e.stopPropagation(); deleteNode(node.id); }}>x</button>
                <span className="wf-node-icon">{node.agentIcon}</span>
                <span className="wf-node-label">{node.agentName}</span>
                <div className="wf-handle wf-handle-left" data-node-id={node.id} data-side="left" onMouseDown={e => onHandleMouseDown(e, node.id, 'left')} />
                <div className="wf-handle wf-handle-right" data-node-id={node.id} data-side="right" onMouseDown={e => onHandleMouseDown(e, node.id, 'right')} />
              </div>
            ))}

            {nodes.length === 0 && (
              <div className="wf-empty">Drag agents from the sidebar to get started</div>
            )}
          </div>
        </div>
        </div>

        {/* Chat panel (right side, shown after compilation) */}
        {compiled && chatAgentId && (
          chatCollapsed ? (
            <div className="wf-chat-collapsed">
              <button
                className="wf-chat-toggle"
                onClick={() => setChatCollapsed(false)}
                title="Expand chat"
              >◀</button>
            </div>
          ) : (
            <WorkflowChatPanel
              agentId={chatAgentId}
              agentName={agents.find(a => a.id === chatAgentId)?.name ?? chatAgentId}
              allAgents={nodes.filter(n => n.type === 'agent').map(n => ({ id: n.agentId, name: n.agentName }))}
              onSelectAgent={setChatAgentId}
              onCollapse={() => setChatCollapsed(true)}
            />
          )
        )}
      </div>

      {/* Guardrails compile modal */}
      {showGuardrailsModal && (
        <div className="wf-error-overlay" onClick={() => setShowGuardrailsModal(false)}>
          <div className="wf-error-popup" onClick={e => e.stopPropagation()}>
            <div className="wf-error-header">
              <span>Compile Workflow</span>
              <button className="wf-error-close" onClick={() => setShowGuardrailsModal(false)}>✕</button>
            </div>
            <div className="wf-error-body">
              <p>Enable human-in-the-loop guardrails on interface transitions?</p>
              <p style={{ fontSize: '0.85em', color: '#888', marginTop: 6 }}>
                When enabled, the agent will pause and wait for your approval before
                passing control to the next node in the workflow.
              </p>
            </div>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', padding: '0 16px 16px' }}>
              <button className="wf-header-btn" onClick={() => handlePostGuardrails(false)}>No</button>
              <button className="wf-header-btn" onClick={() => handlePostGuardrails(true)}>Yes</button>
            </div>
          </div>
        </div>
      )}

      {/* Create Agent modal */}
      {showCreateAgentModal && (
        <div className="wf-error-overlay" onClick={() => setShowCreateAgentModal(false)}>
          <div className="wf-create-agent-popup" onClick={e => e.stopPropagation()}>
            <div className="wf-error-header">
              <span>Create Agent</span>
              <button className="wf-error-close" onClick={() => setShowCreateAgentModal(false)}>✕</button>
            </div>
            <div className="wf-create-agent-body">
              <AgentFormContent
                lockedPlayground={projectPath}
                onSuccess={(agentId, agentName, agentModel) => {
                  setAgents(prev => [...prev, { id: agentId, name: agentName, icon: '\u{1F916}', model: agentModel }]);
                  setShowCreateAgentModal(false);
                }}
                onCancel={() => setShowCreateAgentModal(false)}
              />
            </div>
          </div>
        </div>
      )}

      {/* Agent detail popup (read-only) */}
      {viewAgentData && (
        <div className="wf-error-overlay" onClick={() => setViewAgentData(null)}>
          <div className="wf-create-agent-popup" onClick={e => e.stopPropagation()}>
            <div className="wf-error-header">
              <span>{viewAgentData.name}</span>
              <button className="wf-error-close" onClick={() => setViewAgentData(null)}>✕</button>
            </div>
            <div className="wf-create-agent-body">
              <AgentFormContent
                readOnly
                initialData={viewAgentData.data}
                onSuccess={() => {}}
              />
            </div>
          </div>
        </div>
      )}

      {/* Interface config popup */}
      {editingInterface && interfaceDefaults[editingInterface.type] && (
        <div className="wf-error-overlay" onClick={() => setEditingInterface(null)}>
          <div className="wf-create-agent-popup" onClick={e => e.stopPropagation()}>
            <div className="wf-error-header">
              <span>{editingInterface.name} Interface</span>
              <button className="wf-error-close" onClick={() => setEditingInterface(null)}>✕</button>
            </div>
            <div className="wf-create-agent-body">
              <InterfaceFormContent
                interfaceType={editingInterface.type}
                initialData={interfaceConfigs[editingInterface.type]}
                defaults={interfaceDefaults[editingInterface.type]}
                onSave={(config) => {
                  const updated = { ...interfaceConfigs, [editingInterface.type]: config };
                  // Remove empty configs
                  if (Object.keys(config).length === 0) delete updated[editingInterface.type];
                  setInterfaceConfigs(updated);
                  setEditingInterface(null);
                  // Persist to backend
                  if (workflowId) {
                    fetch(`http://${process.env.OTTO_NODE_ADDR}/workflow-store/${workflowId}`, {
                      method: 'PUT',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ interfaceConfigs: updated }),
                    }).catch(() => {});
                  }
                }}
                onCancel={() => setEditingInterface(null)}
              />
            </div>
          </div>
        </div>
      )}

      {/* Version history */}
      {showVersions && workflowId && (
        <WorkflowVersionsPopup
          workflowId={workflowId}
          workflowName={workflowName}
          nameOf={nodeName}
          onClose={() => setShowVersions(false)}
          onRestored={applyRestored}
        />
      )}

      {/* Error popup */}
      {errorPopup && (
        <div className="wf-error-overlay" onClick={() => setErrorPopup(null)}>
          <div className="wf-error-popup" onClick={e => e.stopPropagation()}>
            <div className="wf-error-header">
              <span>Error</span>
              <button className="wf-error-close" onClick={() => setErrorPopup(null)}>✕</button>
            </div>
            <div className="wf-error-body">{errorPopup}</div>
          </div>
        </div>
      )}
    </div>
  );
}
