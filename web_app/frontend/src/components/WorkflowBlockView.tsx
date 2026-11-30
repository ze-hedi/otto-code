import { useState, useEffect, useRef } from 'react';
import {
  INTERFACES, NODE_W, NODE_H, IFACE_SIZE, AGENT_ICON, WORKFLOW_ICON, getHandlePos, bezierPath,
} from './workflowGraph';
import type { HandleSide } from './workflowGraph';

interface Component { id: string; type: string; x: number; y: number }
interface Connection { from: string; fromSide: HandleSide; to: string; toSide: HandleSide }

const PAD = 40;

/** Read-only drawing of the workflow inside a workflow block, scaled to fit its pane. */
export function WorkflowBlockView({ workflowId, name, agentNames, workflowNames, onClose }: {
  workflowId: string;
  name: string;
  agentNames: Record<string, string>;
  workflowNames: Record<string, string>;
  onClose: () => void;
}) {
  const [schema, setSchema] = useState<{ components: Component[]; connections: Connection[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const paneRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setSchema(null);
    setError(null);
    fetch(`http://localhost:4000/workflow-store/${workflowId}`)
      .then(async res => {
        const body = await res.json();
        if (!res.ok) throw new Error(body.error ?? `Failed to load workflow (${res.status})`);
        setSchema(body.schema ?? { components: [], connections: [] });
      })
      .catch(err => setError(err.message));
  }, [workflowId]);

  useEffect(() => {
    const pane = paneRef.current;
    if (!pane) return;
    const observer = new ResizeObserver(([entry]) =>
      setSize({ w: entry.contentRect.width, h: entry.contentRect.height }));
    observer.observe(pane);
    return () => observer.disconnect();
  }, []);

  const components = schema?.components ?? [];
  const byId = new Map(components.map(c => [c.id, c]));

  // Fit the drawing in the pane (never zoom in past 100%)
  const minX = Math.min(...components.map(c => c.x));
  const minY = Math.min(...components.map(c => c.y));
  const maxX = Math.max(...components.map(c => c.x + (c.type === 'interface' ? IFACE_SIZE : NODE_W)));
  const maxY = Math.max(...components.map(c => c.y + (c.type === 'interface' ? IFACE_SIZE : NODE_H)));
  const scale = components.length === 0 ? 1 : Math.min(1,
    (size.w - 2 * PAD) / (maxX - minX),
    (size.h - 2 * PAD) / (maxY - minY));
  const x = (size.w - (maxX - minX) * scale) / 2 - minX * scale;
  const y = (size.h - (maxY - minY) * scale) / 2 - minY * scale;
  const transform = `translate(${x}px,${y}px) scale(${scale})`;

  return (
    <div className="wf-block-view">
      <div className="wf-block-view-header">
        <span className="wf-block-view-title">{WORKFLOW_ICON} {name}</span>
        <span className="wf-block-view-hint">read-only · edit it from its own page</span>
        <button className="wf-block-view-close" onClick={onClose} title="Close">✕</button>
      </div>
      <div ref={paneRef} className="wf-canvas wf-block-view-canvas">
        {error && <div className="wf-empty">{error}</div>}
        {schema && components.length === 0 && <div className="wf-empty">This workflow is empty</div>}
        {components.length > 0 && size.w > 0 && <>
          <svg className="wf-svg" style={{ transform, transformOrigin: '0 0' }}>
            <defs>
              <marker id="arrow-block" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse">
                <path d="M0,0 L10,5 L0,10 Z" fill="var(--accent)" />
              </marker>
            </defs>
            {schema!.connections.map((c, i) => {
              const from = byId.get(c.from);
              const to = byId.get(c.to);
              if (!from || !to) return null;
              const p1 = getHandlePos(from, c.fromSide);
              const p2 = getHandlePos(to, c.toSide);
              return <path key={i} d={bezierPath(p1.x, p1.y, p2.x, p2.y, c.fromSide, c.toSide)} className="wf-arrow wf-arrow-static" markerEnd="url(#arrow-block)" />;
            })}
          </svg>
          <div className="wf-viewport" style={{ transform, transformOrigin: '0 0' }}>
            {components.map(c => c.type === 'interface' ? (
              <div key={c.id} className="wf-iface-node wf-static-node" style={{ left: c.x, top: c.y, width: IFACE_SIZE, height: IFACE_SIZE }}
                title={INTERFACES.find(i => i.id === c.id)?.name}>
                <span className="wf-iface-icon">{INTERFACES.find(i => i.id === c.id)?.icon ?? '⬡'}</span>
              </div>
            ) : (
              <div key={c.id} className={`wf-node wf-static-node${c.type === 'workflow' ? ' wf-block' : ''}`}
                style={{ left: c.x, top: c.y, width: NODE_W, height: NODE_H }}>
                <span className="wf-node-icon">{c.type === 'workflow' ? WORKFLOW_ICON : AGENT_ICON}</span>
                <span className="wf-node-label">
                  {c.type === 'workflow' ? workflowNames[c.id] ?? c.id : agentNames[c.id] ?? c.id}
                </span>
              </div>
            ))}
          </div>
        </>}
      </div>
    </div>
  );
}
