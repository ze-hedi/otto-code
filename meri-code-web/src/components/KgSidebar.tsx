import { useState } from 'react';
import type { RefObject } from 'react';
import type { Model, SearchHit } from '../kg/model';
import { KINDS, badgeLetter } from '../kg/types';
import type { CrossMode, KgSettings, UseKind } from '../kg/types';

export const DRAG_TYPE = 'application/x-kg-node';

interface Props {
  model: Model;
  query: string;
  onQuery: (q: string) => void;
  hits: SearchHit[];
  searchRef: RefObject<HTMLInputElement | null>;
  settings: KgSettings;
  onSettings: (s: KgSettings) => void;
  collapsed: Set<string>;
  onToggleGroup: (id: string) => void;
  hidden: Set<string>;
  onToggleHidden: (id: string) => void;
  selectedId: string | null;
  onFocusNode: (id: string) => void;
}

const KIND_HELP: Record<UseKind, string> = {
  inherits: 'base class',
  implements: 'interface it implements',
  member: 'attribute type',
  signature: 'parameter or return type',
  body: 'used inside a method',
};

const WHAT_ICON = { class: 'C', namespace: '{}', method: 'ƒ', attribute: '◆' } as const;

/** A line sample drawn like the edges on the map (stroke, dashes and arrowhead). */
function KindSample({ kind }: { kind: UseKind }) {
  return (
    <svg className="kg-sample" width="40" height="12" viewBox="0 0 40 12">
      <line x1="2" y1="6" x2="30" y2="6" className={`kg-edge kg-edge-${kind}`} />
      {(kind === 'inherits' || kind === 'implements') && <path d="M29,1 L38,6 L29,11 Z" className="kg-marker-inherits" />}
      {kind === 'member' && (
        <>
          <path d="M1,6 L5,3 L9,6 L5,9 Z" className="kg-marker-member" />
          <path d="M30,2 L38,6 L30,10 Z" className="kg-marker-member" />
        </>
      )}
      {(kind === 'signature' || kind === 'body') && <path d="M30,2 L38,6 L30,10" className={`kg-marker-open kg-marker-${kind}`} />}
    </svg>
  );
}

export function KgSidebar(p: Props) {
  const [collapsedSidebar, setCollapsedSidebar] = useState(() => window.innerWidth < 760);
  const [openGroups, setOpenGroups] = useState<Set<string>>(new Set());

  if (collapsedSidebar) {
    return (
      <div className="wf-sidebar wf-sidebar-collapsed">
        <button className="wf-sidebar-toggle" onClick={() => setCollapsedSidebar(false)} title="Expand sidebar">▶</button>
      </div>
    );
  }

  const setKind = (k: UseKind, on: boolean) => p.onSettings({ ...p.settings, kinds: { ...p.settings.kinds, [k]: on } });
  const setCross = (cross: CrossMode) => p.onSettings({ ...p.settings, cross });
  const toggleOpen = (id: string) =>
    setOpenGroups(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const dragNode = (e: React.DragEvent, id: string) => {
    e.dataTransfer.setData(DRAG_TYPE, id);
    e.dataTransfer.effectAllowed = 'move';
  };

  return (
    <div className="wf-sidebar kg-sidebar">
      <button className="wf-sidebar-toggle" onClick={() => setCollapsedSidebar(true)} title="Collapse sidebar">◀</button>

      <div className="kg-search">
        <input
          ref={p.searchRef}
          value={p.query}
          onChange={e => p.onQuery(e.target.value)}
          placeholder="Search classes, members…  ( / )"
        />
        {p.query && <button className="kg-search-clear" onClick={() => p.onQuery('')} title="Clear">✕</button>}
      </div>
      {p.query.trim().length >= 2 && (
        <div className="kg-hits">
          {p.hits.length === 0 && <div className="kg-hits-empty">No match</div>}
          {p.hits.map((h, i) => (
            <button key={i} className="kg-hit-row" onClick={() => p.onFocusNode(h.node)}>
              <span className="kg-hit-icon">{WHAT_ICON[h.what]}</span>
              <span className="kg-hit-text">{h.text}</span>
              {(h.what === 'method' || h.what === 'attribute') && (
                <span className="kg-hit-owner">{p.model.nodes.get(h.node)?.label}</span>
              )}
            </button>
          ))}
        </div>
      )}

      <div className="wf-sidebar-title">Relations</div>
      <div className="kg-legend">
        {KINDS.map(k => (
          <label key={k} className="kg-legend-row" title={KIND_HELP[k]}>
            <input type="checkbox" checked={p.settings.kinds[k]} onChange={e => setKind(k, e.target.checked)} />
            <KindSample kind={k} />
            <span className="kg-legend-name">{k}</span>
            <span className="kg-legend-help">{KIND_HELP[k]}</span>
          </label>
        ))}
        <div className="kg-legend-sub">Between folders</div>
        <div className="kg-segmented">
          {(['bundled', 'individual', 'hidden'] as CrossMode[]).map(m => (
            <button key={m} className={p.settings.cross === m ? 'active' : ''} onClick={() => setCross(m)}>{m}</button>
          ))}
        </div>
        <label className="kg-legend-row">
          <input
            type="checkbox"
            checked={p.settings.nsLinks}
            onChange={e => p.onSettings({ ...p.settings, nsLinks: e.target.checked })}
          />
          <span className="kg-legend-name">namespace links</span>
          <span className="kg-legend-help">all, not only the focused ones</span>
        </label>
      </div>

      <div className="wf-sidebar-title">Folders</div>
      <div className="kg-tree">
        {[...p.model.groups.values()].filter(g => g.kind !== 'namespaces').map(g => (
          <div key={g.id} className="kg-tree-group">
            <div className="kg-tree-head">
              <button className="kg-tree-toggle" onClick={() => toggleOpen(g.id)}>{openGroups.has(g.id) ? '▾' : '▸'}</button>
              <button className="kg-tree-label" onClick={() => toggleOpen(g.id)}>{g.label}</button>
              <span className="kg-tree-count">{g.nodes.length}</span>
              <button
                className="kg-tree-action"
                title={p.collapsed.has(g.id) ? 'Expand on the map' : 'Collapse on the map'}
                onClick={() => p.onToggleGroup(g.id)}
              >
                {p.collapsed.has(g.id) ? '⊞' : '⊟'}
              </button>
            </div>
            {openGroups.has(g.id) &&
              g.nodes.map(id => {
                const n = p.model.nodes.get(id)!;
                const off = p.hidden.has(id);
                return (
                  <div
                    key={id}
                    className={`kg-tree-item${off ? ' off' : ''}${p.selectedId === id ? ' active' : ''}`}
                    draggable
                    onDragStart={e => dragNode(e, id)}
                    onClick={() => p.onFocusNode(id)}
                    title={off ? 'Hidden: drag it onto the map to show it there' : n.cls?.qualified_name}
                  >
                    <span className={`kg-badge kg-badge-${n.cls?.stub ? 'stub' : n.cls?.kind}`}>
                      {badgeLetter(n.cls)}
                    </span>
                    <span className="kg-tree-name">{n.label}</span>
                    <button
                      className="kg-tree-eye"
                      title={off ? 'Show on the map' : 'Hide from the map'}
                      onClick={e => {
                        e.stopPropagation();
                        p.onToggleHidden(id);
                      }}
                    >
                      {off ? '◌' : '●'}
                    </button>
                  </div>
                );
              })}
          </div>
        ))}
      </div>

      {p.model.groups.has('@namespaces') && (
        <>
          <div className="wf-sidebar-title">Namespaces</div>
          <div className="kg-tree">
            {p.model.groups.get('@namespaces')!.nodes.map(id => {
              const ns = p.model.nodes.get(id)!.ns!;
              return (
                <div
                  key={id}
                  className={`kg-tree-item${p.selectedId === id ? ' active' : ''}`}
                  onClick={() => p.onFocusNode(id)}
                  title={ns.declared ? 'Declared in this repository' : 'External library'}
                >
                  <span className="kg-pill-icon">{ns.declared ? '{}' : '⬡'}</span>
                  <span className="kg-tree-name">{ns.name}</span>
                  <span className="kg-tree-count">{ns.users}</span>
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
