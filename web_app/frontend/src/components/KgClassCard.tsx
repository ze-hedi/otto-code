import { memo } from 'react';
import { cardSubtitle, compartmentRows } from '../kg/geometry';
import type { Box } from '../kg/geometry';
import type { GNode } from '../kg/model';
import { badgeLetter } from '../kg/types';

/** UML visibility glyphs. */
export const VIS = { public: '+', protected: '#', private: '−' } as const;

interface NodeProps {
  node: GNode;
  box: Box;
  selected: boolean;
  dimmed: boolean;
  matched: boolean;
  onMouseDown: (e: React.MouseEvent, id: string) => void;
  onHover: (id: string | null) => void;
}

interface CardProps extends NodeProps {
  expanded: boolean;
  fresh: 'new' | 'changed' | undefined;
  onToggleExpand: (id: string) => void;
  onHide: (id: string) => void;
}

const stop = (e: React.MouseEvent) => e.stopPropagation();

function state(p: NodeProps) {
  return `${p.selected ? ' selected' : ''}${p.dimmed ? ' kg-dim' : ''}${p.matched ? ' kg-match' : ''}`;
}

/** A class or struct: name, namespace and member counts; members as UML compartments when
 * expanded. Methods and attributes are never nodes of their own. */
export const KgClassCard = memo(function KgClassCard(p: CardProps) {
  const c = p.node.cls!;
  const rows = p.expanded && !c.stub ? compartmentRows(p.node) : null;
  return (
    <div
      className={`kg-card${c.stub ? ' kg-stub' : ''}${p.expanded ? ' expanded' : ''}${state(p)}`}
      style={{ left: p.box.x, top: p.box.y, width: p.box.w, height: p.box.h }}
      onMouseDown={e => p.onMouseDown(e, p.node.id)}
      onMouseEnter={() => p.onHover(p.node.id)}
      onMouseLeave={() => p.onHover(null)}
      onDoubleClick={() => !c.stub && p.onToggleExpand(p.node.id)}
      title={c.stub ? `${c.qualified_name}: used by other classes, not extracted yet` : c.description}
    >
      <button className="kg-card-hide" title="Hide from the map" onMouseDown={stop} onClick={() => p.onHide(p.node.id)}>
        ×
      </button>
      <div className="kg-card-top">
        <div className="kg-card-head">
          <span className={`kg-badge kg-badge-${c.stub ? 'stub' : c.kind}`}>{badgeLetter(c)}</span>
          <span className="kg-card-name">{p.node.label}</span>
          {c.template_params && <span className="kg-chip" title={`template ${c.template_params}`}>&lt;T&gt;</span>}
          {p.fresh && <span className={`kg-fresh kg-fresh-${p.fresh}`}>{p.fresh}</span>}
          {!c.stub && (
            <button
              className="kg-card-expand"
              title={p.expanded ? 'Hide members' : 'Show members'}
              onMouseDown={stop}
              onClick={() => p.onToggleExpand(p.node.id)}
            >
              {p.expanded ? '▴' : '▾'}
            </button>
          )}
        </div>
        <div className="kg-card-sub">{cardSubtitle(p.node)}</div>
      </div>
      {rows && rows.attrs.length + rows.moreAttrs > 0 && (
        <div className="kg-compartment">
          {rows.attrs.map((a, i) => (
            <div key={i} className="kg-row" title={`${a.name} : ${a.type}\n${a.description}`}>
              <span className="kg-vis">{VIS[a.visibility]}</span>
              <span className="kg-row-name">{a.name}</span>
              <span className="kg-row-type"> : {a.type}</span>
            </div>
          ))}
          {rows.moreAttrs > 0 && <div className="kg-row kg-row-more">+ {rows.moreAttrs} more attributes</div>}
        </div>
      )}
      {rows && rows.methods.length + rows.moreMethods > 0 && (
        <div className="kg-compartment">
          {rows.methods.map((m, i) => (
            <div key={i} className="kg-row" title={`${m.name}${m.signature}${m.return_type ? ` : ${m.return_type}` : ''}\n${m.description}`}>
              <span className="kg-vis">{VIS[m.visibility]}</span>
              <span className="kg-row-name">{m.name}</span>
              <span className="kg-row-type">
                {m.signature || '()'}
                {m.return_type ? ` : ${m.return_type}` : ''}
              </span>
            </div>
          ))}
          {rows.moreMethods > 0 && <div className="kg-row kg-row-more">+ {rows.moreMethods} more methods</div>}
        </div>
      )}
    </div>
  );
});

/** A namespace the code uses: `{}` when the repository declares it, a package when it is a
 * library's. The badge counts the classes that use it. */
export const KgNamespacePill = memo(function KgNamespacePill(p: NodeProps) {
  const ns = p.node.ns!;
  return (
    <div
      className={`kg-pill${ns.declared ? '' : ' kg-pill-external'}${state(p)}`}
      style={{ left: p.box.x, top: p.box.y, width: p.box.w, height: p.box.h }}
      onMouseDown={e => p.onMouseDown(e, p.node.id)}
      onMouseEnter={() => p.onHover(p.node.id)}
      onMouseLeave={() => p.onHover(null)}
      title={`${ns.name}: ${ns.declared ? 'declared in this repository' : 'external library'}, used by ${ns.users} classes`}
    >
      <span className="kg-pill-icon">{ns.declared ? '{}' : '⬡'}</span>
      <span className="kg-pill-name">{ns.name}</span>
      <span className="kg-pill-count">{ns.users}</span>
    </div>
  );
});
