import { useEffect, useRef, useState } from 'react';
import { orderedMethods } from '../kg/model';
import type { DrawnEdge, Edge, Model } from '../kg/model';
import { API, KINDS } from '../kg/types';
import type { KgSource, UseKind } from '../kg/types';
import { VIS } from './KgClassCard';

export type Selection = { type: 'node'; id: string } | { type: 'edge'; edge: DrawnEdge };

interface Props {
  graph: string;
  model: Model;
  selection: Selection;
  expanded: Set<string>;
  hidden: Set<string>;
  onNavigate: (nodeId: string) => void;
  onCenter: (nodeId: string) => void;
  onToggleExpand: (nodeId: string) => void;
  onToggleHidden: (nodeId: string) => void;
  onClose: () => void;
}

interface Location {
  file: string;
  line: number;
}

const label = (model: Model, id: string) => {
  const n = model.nodes.get(id);
  return n?.cls?.qualified_name ?? n?.ns?.name ?? id.slice(2);
};

export function KindChips({ kinds }: { kinds: UseKind[] }) {
  const sorted = [...kinds].sort((a, b) => KINDS.indexOf(a) - KINDS.indexOf(b));
  return (
    <span className="kg-kinds">
      {sorted.map(k => (
        <span key={k} className={`kg-kind kg-kind-${k}`}>{k}</span>
      ))}
    </span>
  );
}

function CodePreview({ graph, at, onClose }: { graph: string; at: Location; onClose: () => void }) {
  const [src, setSrc] = useState<KgSource | null>(null);
  const [error, setError] = useState<string | null>(null);
  const hit = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setSrc(null);
    setError(null);
    const q = new URLSearchParams({ file: at.file, line: String(at.line), context: '14' });
    fetch(`${API}/${encodeURIComponent(graph)}/source?${q}`)
      .then(async r => {
        const data = await r.json();
        if (!r.ok) throw new Error(data.error ?? `HTTP ${r.status}`);
        setSrc(data);
      })
      .catch(e => setError(e.message));
  }, [graph, at.file, at.line]);

  useEffect(() => {
    hit.current?.scrollIntoView({ block: 'center' });
  }, [src]);

  return (
    <div className="kg-code">
      <div className="kg-code-head">
        <span className="kg-mono">{at.file}:{at.line}</span>
        <button className="kg-link" onClick={() => navigator.clipboard?.writeText(`${at.file}:${at.line}`)}>copy</button>
        <button className="kg-link" onClick={onClose}>close</button>
      </div>
      {error && <div className="kg-code-error">{error}</div>}
      {src && (
        <div className="kg-code-body">
          {src.lines.map((text, i) => {
            const n = src.start + i;
            return (
              <div key={n} ref={n === at.line ? hit : undefined} className={`kg-code-line${n === at.line ? ' hit' : ''}`}>
                <span className="kg-code-no">{n}</span>
                <span className="kg-code-text">{text || ' '}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function Loc({ at, onOpen, prefix }: { at: Location; onOpen: (l: Location) => void; prefix?: string }) {
  return (
    <button className="kg-loc" onClick={() => onOpen(at)} title="Show the code">
      {prefix && <span className="kg-loc-prefix">{prefix}</span>}
      {at.file}:{at.line}
    </button>
  );
}

function RelationList({ title, items, model, onNavigate }: {
  title: string;
  items: { id: string; kinds: UseKind[] }[];
  model: Model;
  onNavigate: (id: string) => void;
}) {
  if (items.length === 0) return null;
  return (
    <section className="kg-section">
      <h4>{title} <span className="kg-count-label">{items.length}</span></h4>
      {items.map(it => (
        <button key={it.id} className="kg-rel" onClick={() => onNavigate(it.id)}>
          <span className="kg-rel-name">{label(model, it.id)}</span>
          {it.kinds.length > 0 && <KindChips kinds={it.kinds} />}
        </button>
      ))}
    </section>
  );
}

/** Right-hand panel: everything the graph knows about the selected class, namespace or edge. */
export function KgDetailsPanel(p: Props) {
  const [code, setCode] = useState<Location | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const key = p.selection.type === 'node' ? p.selection.id : p.selection.edge.key;

  useEffect(() => {
    setCode(null);
    setOpen(null);
  }, [key]);

  let body: React.ReactNode;
  if (p.selection.type === 'edge') {
    const e = p.selection.edge;
    const from = e.from.startsWith('g:') ? e.from.slice(2) : label(p.model, e.from);
    const to = e.to.startsWith('g:') ? e.to.slice(2) : label(p.model, e.to);
    body = (
      <>
        <div className="kg-panel-title">
          <span className="kg-panel-name">{from} → {to}</span>
        </div>
        <p className="kg-muted">
          {e.kind === 'ns'
            ? 'The class uses this namespace.'
            : `${e.members.length} use${e.members.length > 1 ? 's' : ''}: ${e.kinds.join(', ')}`}
        </p>
        {e.kind !== 'ns' && (
          <section className="kg-section">
            {e.members.map((m: Edge) => (
              <button key={`${m.source}>${m.target}`} className="kg-rel" onClick={() => p.onNavigate(m.source)}>
                <span className="kg-rel-name">
                  {label(p.model, m.source)} → {label(p.model, m.target)}
                </span>
                <KindChips kinds={m.kinds} />
              </button>
            ))}
          </section>
        )}
      </>
    );
  } else {
    const id = p.selection.id;
    const node = p.model.nodes.get(id);
    if (!node) return null;
    const edges = p.model.incident.get(id) ?? [];
    if (node.ns) {
      const users = edges.map(e => ({ id: e.source, kinds: [] as UseKind[] }));
      body = (
        <>
          <div className="kg-panel-title">
            <span className="kg-pill-icon">{node.ns.declared ? '{}' : '⬡'}</span>
            <span className="kg-panel-name">{node.ns.name}</span>
          </div>
          <p className="kg-muted">
            {node.ns.declared ? 'Declared in this repository.' : 'Not declared in this repository: an external library.'}
          </p>
          <RelationList title="Used by" items={users} model={p.model} onNavigate={p.onNavigate} />
        </>
      );
    } else {
      const c = node.cls!;
      const uses = edges.filter(e => e.source === id && e.kinds.length).map(e => ({ id: e.target, kinds: e.kinds }));
      const usedBy = edges.filter(e => e.target === id).map(e => ({ id: e.source, kinds: e.kinds }));
      const namespaces = edges.filter(e => e.source === id && !e.kinds.length).map(e => e.target);
      const toggle = (k: string) => setOpen(o => (o === k ? null : k));
      body = (
        <>
          <div className="kg-panel-title">
            <span className={`kg-badge kg-badge-${c.stub ? 'stub' : c.kind}`}>{c.stub ? '?' : c.kind === 'struct' ? 'S' : 'C'}</span>
            <span className="kg-panel-name">{c.name}</span>
          </div>
          {c.qualified_name !== c.name && <div className="kg-mono kg-muted">{c.qualified_name}</div>}
          <div className="kg-actions">
            <button className="wf-header-btn" onClick={() => p.onCenter(id)}>Center</button>
            {!c.stub && (
              <button className="wf-header-btn" onClick={() => p.onToggleExpand(id)}>
                {p.expanded.has(id) ? 'Hide members' : 'Show members'}
              </button>
            )}
            <button className="wf-header-btn" onClick={() => p.onToggleHidden(id)}>
              {p.hidden.has(id) ? 'Show on map' : 'Hide from map'}
            </button>
          </div>
          {c.stub ? (
            <p className="kg-muted">Other classes use this name, but the class has not been extracted yet.</p>
          ) : (
            <>
              {c.description && <p className="kg-description">{c.description}</p>}
              <div className="kg-meta">
                <Loc at={{ file: c.file!, line: c.line! }} onOpen={setCode} />
                {c.template_params && <span className="kg-mono">template {c.template_params}</span>}
              </div>
            </>
          )}
          {code && <CodePreview graph={p.graph} at={code} onClose={() => setCode(null)} />}
          <RelationList title="Uses" items={uses} model={p.model} onNavigate={p.onNavigate} />
          <RelationList title="Used by" items={usedBy} model={p.model} onNavigate={p.onNavigate} />
          {namespaces.length > 0 && (
            <section className="kg-section">
              <h4>Namespaces <span className="kg-count-label">{namespaces.length}</span></h4>
              <div className="kg-ns-list">
                {namespaces.map(n => (
                  <button key={n} className="kg-ns-chip" onClick={() => p.onNavigate(n)}>{n.slice(2)}</button>
                ))}
              </div>
            </section>
          )}
          {c.attributes.length > 0 && (
            <section className="kg-section">
              <h4>Attributes <span className="kg-count-label">{c.attributes.length}</span></h4>
              {c.attributes.map((a, i) => (
                <div key={i} className={`kg-member${open === `a${i}` ? ' open' : ''}`}>
                  <button className="kg-member-head" onClick={() => toggle(`a${i}`)}>
                    <span className="kg-vis">{VIS[a.visibility]}</span>
                    <span className="kg-member-name">{a.name}</span>
                    <span className="kg-member-type"> : {a.type}</span>
                  </button>
                  {open === `a${i}` && (
                    <div className="kg-member-body">
                      <p>{a.description}</p>
                      <Loc at={{ file: a.file, line: a.line }} onOpen={setCode} />
                    </div>
                  )}
                </div>
              ))}
            </section>
          )}
          {c.methods.length > 0 && (
            <section className="kg-section">
              <h4>Methods <span className="kg-count-label">{c.methods.length}</span></h4>
              {orderedMethods(c).map((m, i) => (
                <div key={i} className={`kg-member${open === `m${i}` ? ' open' : ''}`}>
                  <button className="kg-member-head" onClick={() => toggle(`m${i}`)}>
                    <span className="kg-vis">{VIS[m.visibility]}</span>
                    <span className="kg-member-name">{m.name}</span>
                    <span className="kg-member-type">
                      {m.signature || '()'}
                      {m.return_type ? ` : ${m.return_type}` : ''}
                    </span>
                  </button>
                  {open === `m${i}` && (
                    <div className="kg-member-body">
                      <p>{m.description}</p>
                      <Loc at={{ file: m.file, line: m.line }} onOpen={setCode} prefix={m.decl_file ? 'definition ' : undefined} />
                      {m.decl_file && m.decl_line && (
                        <Loc at={{ file: m.decl_file, line: m.decl_line }} onOpen={setCode} prefix="declaration " />
                      )}
                    </div>
                  )}
                </div>
              ))}
            </section>
          )}
        </>
      );
    }
  }

  return (
    <aside className="kg-panel">
      <button className="kg-panel-close" onClick={p.onClose} title="Close (Esc)">✕</button>
      {body}
    </aside>
  );
}
