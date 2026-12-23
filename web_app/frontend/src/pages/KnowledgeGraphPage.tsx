import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { KgClassCard, KgNamespacePill } from '../components/KgClassCard';
import { KgDetailsPanel, KindChips } from '../components/KgDetailsPanel';
import type { Selection } from '../components/KgDetailsPanel';
import { DRAG_TYPE, KgSidebar } from '../components/KgSidebar';
import { groupBox, nodeSize, route, textWidth, tighten, unionBox } from '../kg/geometry';
import type { Box, Layout, Sizes } from '../kg/geometry';
import { fromSaved, layoutAll, placeMissing, toSaved } from '../kg/layout';
import { baseEdges, buildModel, focusEdges, groupEnd, search } from '../kg/model';
import type { DrawnEdge, Model } from '../kg/model';
import { API, DEFAULT_SETTINGS } from '../kg/types';
import type { KgGraphSummary, KgOverview, KgSavedLayout, KgSettings, Point } from '../kg/types';
import './WorkflowPage.css';
import './KnowledgeGraphPage.css';

type Fresh = Map<string, 'new' | 'changed'>;
type Drag = { kind: 'pan' | 'node' | 'group'; id: string; startX: number; startY: number; origin: Point; moved: boolean };

const LIVE_MS = 5000;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const enc = encodeURIComponent;

function sizesFor(model: Model, expanded: Set<string>): Sizes {
  const sizes: Sizes = new Map();
  for (const n of model.nodes.values()) sizes.set(n.id, nodeSize(n, expanded.has(n.id)));
  return sizes;
}

function mergeSettings(saved?: Partial<KgSettings> & { manual?: boolean }): KgSettings & { manual?: boolean } {
  return { ...DEFAULT_SETTINGS, ...saved, kinds: { ...DEFAULT_SETTINGS.kinds, ...saved?.kinds } };
}

function without<T>(set: Set<T>, value: T): Set<T> {
  const next = new Set(set);
  next.delete(value);
  return next;
}

function toggled<T>(set: Set<T>, value: T): Set<T> {
  const next = new Set(set);
  if (next.has(value)) next.delete(value);
  else next.add(value);
  return next;
}

/** Changes worth a redraw: classes added, removed or rewritten, edges added or removed. */
function signature(o: KgOverview | null): string {
  if (!o) return '';
  const latest = o.classes.reduce((t, c) => (c.updated_at && c.updated_at > t ? c.updated_at : t), '');
  return `${o.classes.length}|${o.uses.length}|${o.namespaces.length}|${latest}|${o.graph.commit ?? ''}`;
}

function SyncChip({ overview, stubs }: { overview: KgOverview; stubs: number }) {
  const { graph, repo } = overview;
  const short = graph.commit?.slice(0, 7);
  return (
    <>
      {!graph.commit ? (
        <span className="kg-status kg-status-warning" title="No run has finished: finalize_graph has not recorded a commit yet">
          ⚠ not finalized
        </span>
      ) : repo?.behind === 0 ? (
        <span className="kg-status kg-status-good" title={`Synced to ${graph.commit}, the repository's HEAD`}>✓ synced {short}</span>
      ) : repo && repo.behind ? (
        <span className="kg-status kg-status-warning" title={`Synced to ${graph.commit}; HEAD is ${repo.head}`}>
          ⚠ {repo.behind} commit{repo.behind > 1 ? 's' : ''} behind HEAD
        </span>
      ) : (
        <span className="kg-status" title={repo ? `HEAD is ${repo.head}` : 'The source root is not a git repository'}>synced {short}</span>
      )}
      {stubs > 0 && (
        <span className="kg-status kg-status-warning" title="Classes used by others but not extracted yet">⚠ {stubs} unresolved</span>
      )}
    </>
  );
}

export function KnowledgeGraphPage() {
  const navigate = useNavigate();
  const { projectId } = useParams<{ projectId: string }>();
  const [searchParams, setSearchParams] = useSearchParams();

  const [project, setProject] = useState<{ name: string; path: string } | null>(null);
  const [graphs, setGraphs] = useState<KgGraphSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [overview, setOverview] = useState<KgOverview | null>(null);
  const [layout, setLayout] = useState<Layout | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [settings, setSettings] = useState<KgSettings & { manual?: boolean }>(DEFAULT_SETTINGS);
  const [fresh, setFresh] = useState<Fresh>(new Map());
  const [placedCount, setPlacedCount] = useState(0);
  const [view, setView] = useState({ x: 0, y: 0, scale: 1 });
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [query, setQuery] = useState('');
  const [live, setLive] = useState(false);
  const [tooltip, setTooltip] = useState<{ x: number; y: number; edge: DrawnEdge } | null>(null);
  const [animate, setAnimate] = useState(false);

  const canvasRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const drag = useRef<Drag | null>(null);
  const pendingFit = useRef(false);
  const pendingCenter = useRef<string | null>(null);
  const knownIds = useRef<Set<string>>(new Set());
  const loadToken = useRef(0);

  // ── Which graph ──────────────────────────────────────────────────────────

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch(`http://${process.env.OTTO_NODE_ADDR}/projects`);
        const projects: { project_id: string; name: string; path: string }[] = res.ok ? await res.json() : [];
        const found = projects.find(p => p.project_id === projectId);
        setProject(found ? { name: found.name, path: found.path } : null);
      } catch {}
      try {
        const res = await fetch(API);
        const data = await res.json();
        if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
        setGraphs(data);
      } catch (e: any) {
        setError(e?.message ?? String(e));
        setGraphs([]);
      }
    })();
  }, [projectId]);

  const projectGraphs = useMemo(() => {
    const norm = (p: string) => p.replace(/\/+$/, '');
    return (graphs ?? []).filter(g => project && norm(g.source_root) === norm(project.path));
  }, [graphs, project]);
  const graphName = searchParams.get('graph') ?? projectGraphs[0]?.name ?? null;

  // ── Load a graph and its saved layout ────────────────────────────────────

  useEffect(() => {
    if (!graphName) return;
    const token = ++loadToken.current;
    setOverview(null);
    setLayout(null);
    setSelection(null);
    setError(null);
    (async () => {
      try {
        const [ovRes, layRes] = await Promise.all([
          fetch(`${API}/${enc(graphName)}/overview`),
          fetch(`${API}/${enc(graphName)}/layout`),
        ]);
        const ov: KgOverview & { error?: string } = await ovRes.json();
        if (!ovRes.ok) throw new Error(ov.error ?? `HTTP ${ovRes.status}`);
        const saved: (KgSavedLayout & { settings?: { manual?: boolean } }) | null = layRes.ok ? await layRes.json() : null;
        const m = buildModel(ov);
        const big = m.counts.classes > 150;
        const coll = new Set(
          saved?.collapsed ?? (big ? [...m.groups.values()].filter(g => g.kind === 'module').map(g => g.id) : []),
        );
        const exp = new Set((saved?.expanded ?? []).filter(id => m.nodes.has(id)));
        const hid = new Set((saved?.hidden ?? []).filter(id => m.nodes.has(id)));
        const sizes = sizesFor(m, exp);
        const known = Boolean(saved?.groups?.length);
        let lay: Layout;
        let placed: string[] = [];
        if (known) ({ layout: lay, placed } = await placeMissing(m, fromSaved(m, saved!), sizes, hid));
        else lay = await layoutAll(m, sizes, coll, hid);
        if (token !== loadToken.current) return;

        // What changed since the previous visit.
        const fr: Fresh = new Map();
        if (known) for (const id of placed) if (id.startsWith('c:')) fr.set(id, 'new');
        const seen = saved?.last_seen ? Date.parse(saved.last_seen) : null;
        if (seen) {
          for (const n of m.nodes.values()) {
            const t = n.cls?.updated_at ? Date.parse(n.cls.updated_at) : 0;
            if (t > seen && !fr.has(n.id)) fr.set(n.id, 'changed');
          }
        }
        knownIds.current = new Set(m.nodes.keys());
        setOverview(ov);
        setLayout(lay);
        setCollapsed(coll);
        setExpanded(exp);
        setHidden(hid);
        setSettings(mergeSettings(saved?.settings));
        setFresh(fr);
        setPlacedCount(known ? placed.filter(id => id.startsWith('c:')).length : 0);
        pendingFit.current = true;
        // Remember this visit: the next one marks what changes after now.
        fetch(`${API}/${enc(graphName)}/layout`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ last_seen: new Date().toISOString() }),
        }).catch(() => {});
      } catch (e: any) {
        if (token === loadToken.current) setError(e?.message ?? String(e));
      }
    })();
  }, [graphName]);

  const model = useMemo(() => (overview ? buildModel(overview) : null), [overview]);
  const sizes = useMemo(() => (model ? sizesFor(model, expanded) : new Map() as Sizes), [model, expanded]);

  // ── Live: poll the graph while the agent writes it ───────────────────────

  const overviewRef = useRef(overview);
  useEffect(() => {
    overviewRef.current = overview;
  }, [overview]);

  const refresh = useCallback(async () => {
    if (!graphName) return;
    try {
      const res = await fetch(`${API}/${enc(graphName)}/overview`);
      if (!res.ok) return;
      const next: KgOverview = await res.json();
      const prev = overviewRef.current;
      if (!prev || signature(next) === signature(prev)) return;
      const before = new Map(prev.classes.map(c => [c.qualified_name, c.updated_at]));
      setFresh(f => {
        const out = new Map(f);
        for (const c of next.classes) {
          const id = `c:${c.qualified_name}`;
          if (before.has(c.qualified_name) && before.get(c.qualified_name) !== c.updated_at && !out.has(id)) out.set(id, 'changed');
        }
        return out;
      });
      setOverview(next);
    } catch {}
  }, [graphName]);

  useEffect(() => {
    if (!live) return;
    const timer = window.setInterval(refresh, LIVE_MS);
    return () => window.clearInterval(timer);
  }, [live, refresh]);

  // Place what has no position yet: classes the agent just added, classes shown again.
  useEffect(() => {
    if (!model || !layout) return;
    const missing =
      [...model.groups.keys()].some(g => !layout.groups[g]) ||
      [...model.nodes.keys()].some(id => !hidden.has(id) && !layout.nodes[id]);
    if (!missing) return;
    let cancelled = false;
    placeMissing(model, layout, sizes, hidden).then(({ layout: next, placed }) => {
      if (cancelled) return;
      const added = placed.filter(id => id.startsWith('c:') && !knownIds.current.has(id));
      for (const id of model.nodes.keys()) knownIds.current.add(id);
      if (added.length) {
        setFresh(f => new Map([...f, ...added.map(id => [id, 'new'] as const)]));
        setPlacedCount(n => n + added.length);
      }
      setLayout(next);
    });
    return () => {
      cancelled = true;
    };
  }, [model, layout, hidden, sizes]);

  // ── Save the layout (debounced) ──────────────────────────────────────────

  useEffect(() => {
    if (!graphName || !model || !layout) return;
    const timer = window.setTimeout(() => {
      fetch(`${API}/${enc(graphName)}/layout`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...toSaved(model, layout),
          collapsed: [...collapsed],
          expanded: [...expanded],
          hidden: [...hidden],
          settings,
        }),
      }).catch(() => {});
    }, 600);
    return () => window.clearTimeout(timer);
  }, [graphName, model, layout, collapsed, expanded, hidden, settings]);

  // ── Geometry of what is on screen ────────────────────────────────────────

  const boxes = useMemo(() => {
    const out = new Map<string, Box>();
    if (!model || !layout) return out;
    for (const g of model.groups.values()) {
      const b = groupBox(model, g, layout, sizes, collapsed, hidden);
      if (b) out.set(g.id, b);
    }
    return out;
  }, [model, layout, sizes, collapsed, hidden]);

  const nodeBox = useCallback(
    (id: string): Box | null => {
      const n = model?.nodes.get(id);
      const p = layout?.nodes[id];
      const origin = n && layout?.groups[n.group];
      if (!n || !p || !origin) return null;
      const s = sizes.get(id)!;
      return { x: origin.x + p.x, y: origin.y + p.y, w: s.w, h: s.h };
    },
    [model, layout, sizes],
  );

  const endBox = useCallback(
    (end: string) => (end.startsWith('g:') ? boxes.get(end.slice(2)) ?? null : nodeBox(end)),
    [boxes, nodeBox],
  );

  const viewState = useMemo(() => ({ settings, hidden, collapsed }), [settings, hidden, collapsed]);
  const base = useMemo(() => (model ? baseEdges(model, viewState) : []), [model, viewState]);
  const selectedId = selection?.type === 'node' ? selection.id : null;
  const focusId = hoverId ?? selectedId;
  const focus = useMemo(
    () => (model && focusId && model.nodes.has(focusId) ? focusEdges(model, viewState, focusId) : []),
    [model, viewState, focusId],
  );
  const related = useMemo(() => {
    if (focusId) {
      const s = new Set([focusId]);
      for (const e of focus) {
        s.add(e.from);
        s.add(e.to);
      }
      return s;
    }
    if (selection?.type === 'edge') {
      const e = selection.edge;
      return new Set([e.from, e.to, ...e.members.flatMap(m => [m.source, m.target])]);
    }
    return null;
  }, [focusId, focus, selection]);

  const hits = useMemo(() => (model ? search(model, query) : []), [model, query]);
  const matched = useMemo(
    () => (model && query.trim().length >= 2 ? new Set(search(model, query, Infinity).map(h => h.node)) : null),
    [model, query],
  );
  const dimmed = (id: string) => (related ? !related.has(id) : matched ? !matched.has(id) : false);

  // ── View: pan, zoom, fit, center ─────────────────────────────────────────

  const viewRef = useRef(view);
  useEffect(() => {
    viewRef.current = view;
  }, [view]);

  const fit = useCallback(() => {
    const el = canvasRef.current;
    const all = unionBox([...boxes.values()]);
    if (!el || !all) return;
    const W = el.clientWidth;
    const H = el.clientHeight;
    const s = clamp(Math.min((W - 64) / all.w, (H - 64) / all.h), 0.06, 1.1);
    setAnimate(true);
    setView({ scale: s, x: (W - all.w * s) / 2 - all.x * s, y: (H - all.h * s) / 2 - all.y * s });
  }, [boxes]);

  const centerOn = useCallback((b: Box) => {
    const el = canvasRef.current;
    if (!el) return;
    const s = Math.max(viewRef.current.scale, 0.85);
    setAnimate(true);
    setView({ scale: s, x: el.clientWidth / 2 - (b.x + b.w / 2) * s, y: el.clientHeight / 2 - (b.y + b.h / 2) * s });
  }, []);

  useEffect(() => {
    if (!animate) return;
    const t = window.setTimeout(() => setAnimate(false), 320);
    return () => window.clearTimeout(t);
  }, [animate, view]);

  useEffect(() => {
    if (pendingFit.current && boxes.size > 0 && canvasRef.current) {
      pendingFit.current = false;
      fit();
    }
    const id = pendingCenter.current;
    if (id) {
      const b = nodeBox(id);
      if (b) {
        pendingCenter.current = null;
        centerOn(b);
      }
    }
  }, [boxes, fit, nodeBox, centerOn]);

  // Wheel zoom around the cursor. Attached natively: React's wheel listener is passive, so it
  // could not stop a trackpad pinch from zooming the whole page.
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015));
      setView(v => {
        const s = clamp(v.scale * factor, 0.06, 2.5);
        return { scale: s, x: mx - (mx - v.x) * (s / v.scale), y: my - (my - v.y) * (s / v.scale) };
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [model]);

  // ── Dragging (canvas pan, cards, group headers) ──────────────────────────

  const modelRef = useRef(model);
  const hiddenRef = useRef(hidden);
  const layoutRef = useRef(layout);
  useEffect(() => {
    modelRef.current = model;
    hiddenRef.current = hidden;
    layoutRef.current = layout;
  }, [model, hidden, layout]);

  const startDrag = useCallback((d: Drag) => {
    drag.current = d;
    setTooltip(null);
    const move = (ev: MouseEvent) => {
      const cur = drag.current;
      if (!cur) return;
      const dx = ev.clientX - cur.startX;
      const dy = ev.clientY - cur.startY;
      if (!cur.moved && Math.hypot(dx, dy) < 4) return;
      cur.moved = true;
      const s = viewRef.current.scale;
      if (cur.kind === 'pan') {
        setView(v => ({ ...v, x: cur.origin.x + dx, y: cur.origin.y + dy }));
        return;
      }
      const p = { x: cur.origin.x + dx / s, y: cur.origin.y + dy / s };
      setLayout(l =>
        l && (cur.kind === 'node' ? { ...l, nodes: { ...l.nodes, [cur.id]: p } } : { ...l, groups: { ...l.groups, [cur.id]: p } }),
      );
    };
    const up = () => {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
      const cur = drag.current;
      drag.current = null;
      if (!cur) return;
      if (!cur.moved) {
        if (cur.kind === 'pan') setSelection(null);
        if (cur.kind === 'node') setSelection({ type: 'node', id: cur.id });
        return;
      }
      if (cur.kind === 'pan') return;
      setSettings(s => (s.manual ? s : { ...s, manual: true }));
      const m = modelRef.current;
      const node = cur.kind === 'node' ? m?.nodes.get(cur.id) : null;
      if (m && node) setLayout(l => l && tighten(m.groups.get(node.group)!, l, hiddenRef.current));
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  }, []);

  const onNodeMouseDown = useCallback(
    (e: React.MouseEvent, id: string) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      const p = layoutRef.current?.nodes[id];
      if (p) startDrag({ kind: 'node', id, startX: e.clientX, startY: e.clientY, origin: p, moved: false });
    },
    [startDrag],
  );

  const onGroupMouseDown = (e: React.MouseEvent, id: string) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const p = layout?.groups[id];
    if (p) startDrag({ kind: 'group', id, startX: e.clientX, startY: e.clientY, origin: p, moved: false });
  };

  const onCanvasMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0 || e.target !== e.currentTarget) return;
    startDrag({ kind: 'pan', id: '', startX: e.clientX, startY: e.clientY, origin: { x: view.x, y: view.y }, moved: false });
  };

  const onHover = useCallback((id: string | null) => {
    if (!drag.current) setHoverId(id);
  }, []);

  // ── Actions ──────────────────────────────────────────────────────────────

  const toggleExpand = useCallback((id: string) => setExpanded(prev => toggled(prev, id)), []);
  const toggleHidden = useCallback((id: string) => {
    setHidden(prev => toggled(prev, id));
    setHoverId(null);
  }, []);
  const toggleGroup = (id: string) => setCollapsed(prev => toggled(prev, id));

  /** Select a node and bring it into view, opening its folder or showing it again if needed. */
  const reveal = (id: string) => {
    const n = model?.nodes.get(id);
    if (!n) return;
    setCollapsed(prev => without(prev, n.group));
    setHidden(prev => without(prev, id));
    setSelection({ type: 'node', id });
    pendingCenter.current = id;
    const b = nodeBox(id);
    if (b && !hidden.has(id)) {
      pendingCenter.current = null;
      centerOn(b);
    }
  };

  const relayout = async () => {
    if (!model) return;
    if (settings.manual && !window.confirm('Lay the whole map out again? The positions you set by hand are lost.')) return;
    const next = await layoutAll(model, sizes, collapsed, hidden);
    setLayout(next);
    setSettings(s => ({ ...s, manual: false }));
    setPlacedCount(0);
    pendingFit.current = true;
  };

  const modules = model ? [...model.groups.values()].filter(g => g.kind === 'module') : [];
  const anyOpen = modules.some(g => !collapsed.has(g.id));
  const toggleAllGroups = () => {
    setCollapsed(prev => {
      const next = new Set(prev);
      for (const g of modules) {
        if (anyOpen) next.add(g.id);
        else next.delete(g.id);
      }
      return next;
    });
  };

  // Drop a class from the sidebar: show it (if hidden) where it was dropped.
  const onDrop = (e: React.DragEvent) => {
    const id = e.dataTransfer.getData(DRAG_TYPE);
    const el = canvasRef.current;
    const n = model?.nodes.get(id);
    const origin = n && layout?.groups[n.group];
    if (!model || !n || !origin || !el) return;
    e.preventDefault();
    const rect = el.getBoundingClientRect();
    const s = sizes.get(id)!;
    const x = (e.clientX - rect.left - view.x) / view.scale - origin.x - s.w / 2;
    const y = (e.clientY - rect.top - view.y) / view.scale - origin.y - s.h / 2;
    const nextHidden = without(hidden, id);
    setHidden(nextHidden);
    setCollapsed(prev => without(prev, n.group));
    setLayout(l => l && tighten(model.groups.get(n.group)!, { ...l, nodes: { ...l.nodes, [id]: { x, y } } }, nextHidden));
    setSettings(st => ({ ...st, manual: true }));
    setSelection({ type: 'node', id });
  };

  // Keyboard: Esc clears, F fits, / searches.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing = target?.closest('input, textarea, select');
      if (e.key === 'Escape') {
        if (typing) target?.blur();
        setSelection(null);
        setQuery('');
        return;
      }
      if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'f' || e.key === 'F') fit();
      if (e.key === '/') {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [fit]);

  // ── Render ───────────────────────────────────────────────────────────────

  const transform = { transform: `translate(${view.x}px,${view.y}px) scale(${view.scale})`, transformOrigin: '0 0' };
  const far = view.scale < 0.5;

  const renderEdge = (e: DrawnEdge, labelled: boolean) => {
    const a = endBox(e.from);
    const b = endBox(e.to);
    if (!a || !b) return null;
    const r = route(a, b, e.offset);
    const n = e.members.length;
    const selectedEdge = selection?.type === 'edge' && selection.edge.key === e.key;
    const kindsText = e.kinds.join(' · ');
    return (
      <g key={e.key} className={selectedEdge ? 'kg-edge-selected' : undefined}>
        <path
          d={r.d}
          className={`kg-edge kg-edge-${e.kind}`}
          style={e.kind === 'bundle' ? { strokeWidth: 1.5 + Math.log2(n) * 1.6 } : undefined}
          markerStart={e.kind === 'member' ? 'url(#kg-m-member-start)' : undefined}
          markerEnd={`url(#kg-m-${e.kind})`}
        />
        <path
          d={r.d}
          className="kg-hit"
          onMouseEnter={ev => setTooltip({ x: ev.clientX, y: ev.clientY, edge: e })}
          onMouseMove={ev => setTooltip({ x: ev.clientX, y: ev.clientY, edge: e })}
          onMouseLeave={() => setTooltip(null)}
          onClick={() => setSelection({ type: 'edge', edge: e })}
        />
        {e.kind === 'bundle' && (
          <g className="kg-count" transform={`translate(${r.mid.x},${r.mid.y})`}>
            <rect x={-(10 + String(n).length * 4)} y={-10} width={20 + String(n).length * 8} height={20} rx={10} />
            <text y={4}>{n}</text>
          </g>
        )}
        {labelled && e.kind !== 'bundle' && e.kind !== 'ns' && (
          <g className="kg-edge-label" transform={`translate(${r.mid.x},${r.mid.y})`}>
            <rect x={-kindsText.length * 3 - 6} y={-9} width={kindsText.length * 6 + 12} height={18} rx={9} />
            <text y={4}>{kindsText}</text>
          </g>
        )}
      </g>
    );
  };

  const label = (id: string) => (id.startsWith('g:') ? id.slice(2) : model?.nodes.get(id)?.cls?.qualified_name ?? id.slice(2));

  let content: React.ReactNode = null;
  if (error) {
    content = (
      <div className="kg-message">
        <h3>Cannot load the knowledge graph</h3>
        <p className="kg-mono">{error}</p>
      </div>
    );
  } else if (graphs && !graphName) {
    content = (
      <div className="kg-message">
        <h3>No knowledge graph for this project yet</h3>
        <p>
          Run the <b>knowledge graph creator</b> agent on <span className="kg-mono">{project?.path ?? 'this project'}</span>{' '}
          to build one.
        </p>
        {graphs.length > 0 && (
          <>
            <p>Graphs of other repositories:</p>
            {graphs.map(g => (
              <button key={g.name} className="kg-rel" onClick={() => setSearchParams({ graph: g.name })}>
                <span className="kg-rel-name">{g.name}</span>
                <span className="kg-muted kg-mono">{g.source_root}</span>
              </button>
            ))}
          </>
        )}
      </div>
    );
  } else if (!model || !layout) {
    content = <div className="kg-message kg-muted">Loading the graph…</div>;
  } else if (model.nodes.size === 0) {
    content = (
      <div className="kg-message">
        <h3>This graph is empty</h3>
        <p>The agent may still be building it. Turn on <b>Live</b> to watch classes appear.</p>
      </div>
    );
  } else {
    const groupList = [...model.groups.values()];
    content = (
      <>
        <div className="kg-layer" style={transform}>
          {groupList.map(g => {
            const b = boxes.get(g.id);
            if (!b) return null;
            const count = g.nodes.length;
            const noun = g.kind === 'namespaces' ? (count === 1 ? 'namespace' : 'namespaces') : count === 1 ? 'class' : 'classes';
            if (collapsed.has(g.id)) {
              const methods = g.nodes.reduce((t, id) => t + (model.nodes.get(id)?.cls?.methods.length ?? 0), 0);
              return (
                <div
                  key={g.id}
                  className={`kg-group-card${dimmed(groupEnd(g.id)) ? ' kg-dim' : ''}`}
                  style={{ left: b.x, top: b.y, width: b.w, height: b.h }}
                  onMouseDown={e => onGroupMouseDown(e, g.id)}
                  onDoubleClick={() => toggleGroup(g.id)}
                  title="Double-click to open"
                >
                  <button className="kg-group-toggle" onMouseDown={e => e.stopPropagation()} onClick={() => toggleGroup(g.id)}>▸</button>
                  <div>
                    <div className="kg-group-card-title">{g.label}</div>
                    <div className="kg-group-card-sub">
                      {count} {noun}
                      {methods > 0 ? ` · ƒ ${methods}` : ''}
                    </div>
                  </div>
                </div>
              );
            }
            // Far away, folder names grow like map labels, as large as their box allows.
            const titleSize = far ? Math.min(14 / view.scale, 44, ((b.w - 56) / textWidth(g.label, 700, 14)) * 14) : undefined;
            return (
              <div key={g.id} className={`kg-group kg-group-${g.kind}`} style={{ left: b.x, top: b.y, width: b.w, height: b.h }}>
                <div className="kg-group-head" onMouseDown={e => onGroupMouseDown(e, g.id)} onDoubleClick={() => toggleGroup(g.id)}>
                  <button className="kg-group-toggle" onMouseDown={e => e.stopPropagation()} onClick={() => toggleGroup(g.id)} title="Collapse">
                    ▾
                  </button>
                  <span className="kg-group-title" style={titleSize ? { fontSize: Math.max(14, titleSize) } : undefined}>
                    {g.label}
                  </span>
                  <span className="kg-group-count">
                    {count} {noun}
                  </span>
                </div>
              </div>
            );
          })}
        </div>

        <svg className="wf-svg kg-svg" style={transform}>
          <defs>
            <marker id="kg-m-inherits" viewBox="0 0 14 14" refX="13" refY="7" markerWidth="14" markerHeight="14" markerUnits="userSpaceOnUse" orient="auto">
              <path d="M1,1.5 L13,7 L1,12.5 Z" className="kg-marker-inherits" />
            </marker>
            <marker id="kg-m-implements" viewBox="0 0 14 14" refX="13" refY="7" markerWidth="14" markerHeight="14" markerUnits="userSpaceOnUse" orient="auto">
              <path d="M1,1.5 L13,7 L1,12.5 Z" className="kg-marker-inherits" />
            </marker>
            <marker id="kg-m-member" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="9" markerHeight="9" markerUnits="userSpaceOnUse" orient="auto">
              <path d="M0,0 L10,5 L0,10 Z" className="kg-marker-member" />
            </marker>
            <marker id="kg-m-member-start" viewBox="0 0 14 8" refX="0" refY="4" markerWidth="14" markerHeight="8" markerUnits="userSpaceOnUse" orient="auto">
              <path d="M0,4 L7,0 L14,4 L7,8 Z" className="kg-marker-member" />
            </marker>
            {(['signature', 'body'] as const).map(k => (
              <marker key={k} id={`kg-m-${k}`} viewBox="0 0 10 10" refX="9.5" refY="5" markerWidth="10" markerHeight="10" markerUnits="userSpaceOnUse" orient="auto">
                <path d="M1,1 L9.5,5 L1,9" className={`kg-marker-open kg-marker-${k}`} />
              </marker>
            ))}
            <marker id="kg-m-bundle" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="14" markerHeight="14" markerUnits="userSpaceOnUse" orient="auto">
              <path d="M0,0 L10,5 L0,10 Z" className="kg-marker-bundle" />
            </marker>
            <marker id="kg-m-ns" viewBox="0 0 8 8" refX="4" refY="4" markerWidth="8" markerHeight="8" markerUnits="userSpaceOnUse">
              <circle cx="4" cy="4" r="3" className="kg-marker-ns" />
            </marker>
          </defs>
          <g className={related ? 'kg-dim' : undefined}>{base.map(e => renderEdge(e, false))}</g>
          {focus.length > 0 && <g className="kg-focus">{focus.map(e => renderEdge(e, !hoverId && focusId === selectedId))}</g>}
        </svg>

        <div className="kg-layer" style={transform}>
          {[...model.nodes.values()].map(n => {
            if (hidden.has(n.id) || collapsed.has(n.group)) return null;
            const b = nodeBox(n.id);
            if (!b) return null;
            const common = {
              node: n,
              box: b,
              selected: selectedId === n.id,
              dimmed: dimmed(n.id),
              matched: Boolean(matched?.has(n.id)),
              onMouseDown: onNodeMouseDown,
              onHover,
            };
            return n.type === 'namespace' ? (
              <KgNamespacePill key={n.id} {...common} />
            ) : (
              <KgClassCard
                key={n.id}
                {...common}
                expanded={expanded.has(n.id)}
                fresh={fresh.get(n.id)}
                onToggleExpand={toggleExpand}
                onHide={toggleHidden}
              />
            );
          })}
        </div>
      </>
    );
  }

  return (
    <div className="wf-page kg-page">
      <div className="wf-header">
        <button className="wf-header-btn" onClick={() => navigate(projectId ? `/projects/${projectId}` : '/')}>&#8592; Back</button>
        <span className="wf-header-title">Knowledge Graph{graphName ? ` — ${graphName}` : ''}</span>
        {projectGraphs.length > 1 && (
          <select className="kg-graph-select" value={graphName ?? ''} onChange={e => setSearchParams({ graph: e.target.value })}>
            {projectGraphs.map(g => (
              <option key={g.name} value={g.name}>{g.name}</option>
            ))}
          </select>
        )}
        {overview && model && <SyncChip overview={overview} stubs={model.counts.stubs} />}
        {model && (
          <span className="kg-stats">
            {model.counts.classes} classes · {model.counts.methods} methods · {model.counts.attributes} attributes ·{' '}
            {model.counts.uses} uses · {model.counts.namespaces} namespaces
          </span>
        )}
        <div className="wf-header-actions">
          {placedCount > 0 && (
            <button className="wf-header-btn kg-hint" onClick={relayout} title="New classes were placed below their folders">
              {placedCount} new · Re-layout
            </button>
          )}
          <button className="wf-header-btn" onClick={fit} disabled={!model} title="Fit the map to the screen (F)">Fit</button>
          <button className="wf-header-btn" onClick={toggleAllGroups} disabled={!model}>{anyOpen ? 'Collapse all' : 'Expand all'}</button>
          <button className="wf-header-btn" onClick={relayout} disabled={!model}>Re-layout</button>
          <button
            className={`wf-header-btn${live ? ' active' : ''}`}
            disabled={!graphName}
            onClick={() => {
              if (!live) refresh();
              setLive(l => !l);
            }}
            title={`Reload the graph every ${LIVE_MS / 1000} s, to watch the agent write it`}
          >
            {live ? '● Live' : 'Live'}
          </button>
        </div>
      </div>

      <div className="wf-body">
        <div className="wf-graph-side">
          {model && (
            <KgSidebar
              model={model}
              query={query}
              onQuery={setQuery}
              hits={hits}
              searchRef={searchRef}
              settings={settings}
              onSettings={s => setSettings(prev => ({ ...prev, ...s }))}
              collapsed={collapsed}
              onToggleGroup={toggleGroup}
              hidden={hidden}
              onToggleHidden={toggleHidden}
              selectedId={selectedId}
              onFocusNode={reveal}
            />
          )}
          <div
            ref={canvasRef}
            className={`wf-canvas kg-canvas${far ? ' kg-far' : ''}${animate ? ' kg-animate' : ''}`}
            style={{ '--kg-zoom': view.scale } as React.CSSProperties}
            onMouseDown={onCanvasMouseDown}
            onDragOver={e => {
              if (e.dataTransfer.types.includes(DRAG_TYPE)) e.preventDefault();
            }}
            onDrop={onDrop}
          >
            {content}
            {model && layout && <div className="kg-zoom">{Math.round(view.scale * 100)}%</div>}
          </div>
        </div>
        {selection && model && graphName && (
          <KgDetailsPanel
            graph={graphName}
            model={model}
            selection={selection}
            expanded={expanded}
            hidden={hidden}
            onNavigate={reveal}
            onCenter={id => {
              const b = nodeBox(id);
              if (b) centerOn(b);
            }}
            onToggleExpand={toggleExpand}
            onToggleHidden={toggleHidden}
            onClose={() => setSelection(null)}
          />
        )}
      </div>

      {tooltip && (
        <div className="kg-tooltip" style={{ left: tooltip.x + 14, top: tooltip.y + 14 }}>
          <div className="kg-tooltip-title">
            {label(tooltip.edge.from)} → {label(tooltip.edge.to)}
          </div>
          {tooltip.edge.kind === 'ns' ? (
            <div className="kg-muted">uses the namespace</div>
          ) : tooltip.edge.kind === 'bundle' ? (
            <>
              <div className="kg-muted">
                {tooltip.edge.members.length} use{tooltip.edge.members.length > 1 ? 's' : ''} · click for the list
              </div>
              {tooltip.edge.members.slice(0, 8).map(m => (
                <div key={`${m.source}>${m.target}`} className="kg-tooltip-row">
                  {label(m.source)} → {label(m.target)}
                </div>
              ))}
              {tooltip.edge.members.length > 8 && <div className="kg-muted">…</div>}
            </>
          ) : (
            <KindChips kinds={tooltip.edge.kinds} />
          )}
        </div>
      )}
    </div>
  );
}
