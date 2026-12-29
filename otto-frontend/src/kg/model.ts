// Turns a graph overview into what the canvas draws: groups (source folders, the namespaces lane,
// unresolved placeholders), nodes (classes and namespaces) and the edges actually drawn for the
// current settings, hidden classes and collapsed groups.

import { KINDS } from './types';
import type { KgClass, KgNamespace, KgOverview, KgSettings, UseKind } from './types';

export const NS_GROUP = '@namespaces';
export const STUB_GROUP = '@unresolved';

export const classId = (qn: string) => `c:${qn}`;
export const nsId = (name: string) => `n:${name}`;
/** Edge endpoints are node ids, or `g:<group>` for a collapsed group / a bundle end. */
export const groupEnd = (group: string) => `g:${group}`;

export interface GNode {
  id: string;
  type: 'class' | 'namespace';
  group: string;
  label: string;
  cls?: KgClass;
  ns?: KgNamespace;
}

export interface Group {
  id: string;
  label: string;
  kind: 'module' | 'namespaces' | 'unresolved';
  nodes: string[];
}

export interface Edge {
  source: string;
  target: string;
  kinds: UseKind[];
}

export interface Model {
  nodes: Map<string, GNode>;
  /** Folders in path order, then the namespaces lane and the unresolved box. */
  groups: Map<string, Group>;
  /** Class -> class USES. */
  edges: Edge[];
  /** Class -> namespace USES (no kinds). */
  nsEdges: Edge[];
  /** Edges (both lists) by node, either end. */
  incident: Map<string, Edge[]>;
  counts: { classes: number; stubs: number; methods: number; attributes: number; uses: number; namespaces: number };
}

/** Folder of each class file, minus the prefix all of them share (`src/include/`). */
function folders(classes: KgClass[]): Map<string, string> {
  const dirs = classes
    .filter(c => c.file && !c.stub)
    .map(c => ({ qn: c.qualified_name, dir: c.file!.split('/').slice(0, -1) }));
  let common = dirs.length ? dirs[0].dir.length : 0;
  for (const { dir } of dirs) {
    let i = 0;
    while (i < common && i < dir.length && dir[i] === dirs[0].dir[i]) i++;
    common = i;
  }
  // Keep at least one folder level, so a repo with a single folder still has a name for it.
  common = Math.min(common, Math.max(0, Math.min(...dirs.map(d => d.dir.length)) - 1));
  return new Map(dirs.map(({ qn, dir }) => [qn, dir.slice(common).join('/') || '(root)']));
}

export function buildModel(o: KgOverview): Model {
  const folderOf = folders(o.classes);
  const nodes = new Map<string, GNode>();
  const members = new Map<string, string[]>();
  const add = (n: GNode) => {
    nodes.set(n.id, n);
    members.set(n.group, [...(members.get(n.group) ?? []), n.id]);
  };
  for (const c of o.classes) {
    const group = c.stub || !c.file ? STUB_GROUP : folderOf.get(c.qualified_name)!;
    add({ id: classId(c.qualified_name), type: 'class', group, label: c.name || c.qualified_name, cls: c });
  }
  // The lane lists the project's own namespaces first, then the libraries'.
  const namespaces = [...o.namespaces].sort(
    (a, b) => Number(b.declared) - Number(a.declared) || a.name.localeCompare(b.name),
  );
  for (const ns of namespaces) add({ id: nsId(ns.name), type: 'namespace', group: NS_GROUP, label: ns.name, ns });

  const groups = new Map<string, Group>();
  const folderIds = [...members.keys()].filter(g => !g.startsWith('@')).sort();
  for (const id of folderIds) {
    groups.set(id, { id, label: id, kind: 'module', nodes: members.get(id)!.sort() });
  }
  if (members.has(NS_GROUP)) {
    groups.set(NS_GROUP, { id: NS_GROUP, label: 'Namespaces', kind: 'namespaces', nodes: members.get(NS_GROUP)! });
  }
  if (members.has(STUB_GROUP)) {
    groups.set(STUB_GROUP, { id: STUB_GROUP, label: 'Unresolved', kind: 'unresolved', nodes: members.get(STUB_GROUP)!.sort() });
  }

  const edges: Edge[] = o.uses
    .filter(u => nodes.has(classId(u.source)) && nodes.has(classId(u.target)))
    .map(u => ({ source: classId(u.source), target: classId(u.target), kinds: u.kinds }));
  const nsEdges: Edge[] = o.classes.flatMap(c =>
    c.namespaces.filter(n => nodes.has(nsId(n))).map(n => ({ source: classId(c.qualified_name), target: nsId(n), kinds: [] })),
  );
  const incident = new Map<string, Edge[]>();
  for (const e of [...edges, ...nsEdges]) {
    for (const end of [e.source, e.target]) incident.set(end, [...(incident.get(end) ?? []), e]);
  }

  const real = o.classes.filter(c => !c.stub);
  return {
    nodes,
    groups,
    edges,
    nsEdges,
    incident,
    counts: {
      classes: real.length,
      stubs: o.classes.length - real.length,
      methods: real.reduce((n, c) => n + c.methods.length, 0),
      attributes: real.reduce((n, c) => n + c.attributes.length, 0),
      uses: o.uses.length,
      namespaces: o.namespaces.length,
    },
  };
}

/** The kind an edge is drawn as: its strongest kind that is switched on (null: not drawn). */
export function strongest(kinds: UseKind[], enabled: Record<UseKind, boolean>): UseKind | null {
  return KINDS.find(k => enabled[k] && kinds.includes(k)) ?? null;
}

export interface DrawnEdge {
  key: string;
  from: string;
  to: string;
  /** A class edge's kind; `bundle` when an end is a group; `ns` for a namespace link. */
  kind: UseKind | 'bundle' | 'ns';
  /** Union of the kinds of the class edges it stands for. */
  kinds: UseKind[];
  members: Edge[];
  /** Shift along the side, so A->B and B->A don't overlap. */
  offset: number;
}

export interface View {
  settings: KgSettings;
  hidden: Set<string>;
  collapsed: Set<string>;
}

/** Where an edge end is drawn: the node, its collapsed group, or nowhere (hidden). */
function endOf(model: Model, view: View, id: string): string | null {
  if (view.hidden.has(id)) return null;
  const group = model.nodes.get(id)!.group;
  return view.collapsed.has(group) ? groupEnd(group) : id;
}

function collect(model: Model, view: View, edges: Edge[], lift: (e: Edge) => boolean): DrawnEdge[] {
  const drawn = new Map<string, DrawnEdge>();
  for (const e of edges) {
    const isNs = e.kinds.length === 0;
    const kind = isNs ? 'ns' : strongest(e.kinds, view.settings.kinds);
    if (!kind) continue;
    let from = endOf(model, view, e.source);
    let to = endOf(model, view, e.target);
    if (!from || !to) continue;
    if (lift(e)) {
      from = groupEnd(model.nodes.get(e.source)!.group);
      to = groupEnd(model.nodes.get(e.target)!.group);
    }
    if (from === to) continue;
    const key = `${from}>${to}`;
    const d = drawn.get(key);
    if (d) {
      d.members.push(e);
      for (const k of e.kinds) if (!d.kinds.includes(k)) d.kinds.push(k);
      continue;
    }
    const between = from.startsWith('g:') || to.startsWith('g:');
    drawn.set(key, {
      key,
      from,
      to,
      kind: isNs ? 'ns' : between ? 'bundle' : kind,
      kinds: [...e.kinds],
      members: [e],
      offset: 0,
    });
  }
  for (const d of drawn.values()) {
    if (drawn.has(`${d.to}>${d.from}`)) d.offset = d.from < d.to ? 7 : -7;
    if (d.kind === 'bundle') d.kinds.sort((a, b) => KINDS.indexOf(a) - KINDS.indexOf(b));
  }
  return [...drawn.values()];
}

/** The edges drawn when nothing is focused: folder-internal class edges, cross-folder edges
 * bundled per folder pair (or individual, or none), and namespace links if switched on. */
export function baseEdges(model: Model, view: View): DrawnEdge[] {
  const { cross, nsLinks } = view.settings;
  const crossing = (e: Edge) => model.nodes.get(e.source)!.group !== model.nodes.get(e.target)!.group;
  const classEdges = cross === 'hidden' ? model.edges.filter(e => !crossing(e)) : model.edges;
  return [
    ...collect(model, view, classEdges, e => cross === 'bundled' && crossing(e)),
    ...(nsLinks ? collect(model, view, model.nsEdges, () => false) : []),
  ];
}

/** The edges of one node, never bundled: drawn on top while it is hovered or selected. */
export function focusEdges(model: Model, view: View, id: string): DrawnEdge[] {
  return collect(model, view, model.incident.get(id) ?? [], () => false);
}

export interface SearchHit {
  node: string;
  /** What matched: the class or namespace itself, or one of the class's members. */
  what: 'class' | 'namespace' | 'method' | 'attribute';
  text: string;
}

export function search(model: Model, query: string, limit = 60): SearchHit[] {
  const q = query.trim().toLowerCase();
  if (q.length < 2) return [];
  const hits: SearchHit[] = [];
  for (const n of model.nodes.values()) {
    if (n.ns && n.ns.name.toLowerCase().includes(q)) hits.push({ node: n.id, what: 'namespace', text: n.ns.name });
    const c = n.cls;
    if (!c) continue;
    if (c.qualified_name.toLowerCase().includes(q)) hits.push({ node: n.id, what: 'class', text: c.qualified_name });
    for (const m of c.methods) {
      if (m.name.toLowerCase().includes(q)) hits.push({ node: n.id, what: 'method', text: `${m.name}${m.signature}` });
    }
    for (const a of c.attributes) {
      if (a.name.toLowerCase().includes(q)) hits.push({ node: n.id, what: 'attribute', text: a.name });
    }
  }
  const order = { class: 0, namespace: 1, method: 2, attribute: 3 };
  return hits.sort((a, b) => order[a.what] - order[b.what] || a.text.localeCompare(b.text)).slice(0, limit);
}

/** Constructors and destructor first, then the rest in source order. */
export function orderedMethods(c: KgClass) {
  const rank = (name: string) => (name === c.name ? 0 : name === `~${c.name}` ? 1 : 2);
  return [...c.methods].sort((a, b) => rank(a.name) - rank(b.name));
}
