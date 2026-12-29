// Where groups and nodes go. A full layout is two ELK layered passes, top to bottom ("you
// depend on what is below you"): each group alone with its internal edges, then the group boxes
// with the edges between groups. Later visits keep saved positions and only place what is new.

import type { ELK, ElkNode } from 'elkjs/lib/elk-api';
import { PAD, groupBox, unionBox } from './geometry';
import type { Layout, Sizes } from './geometry';
import type { Group, Model } from './model';
import type { KgSavedLayout, Point } from './types';

let engine: Promise<ELK> | null = null;

function elk(): Promise<ELK> {
  // Loaded on first use: ELK is large and only this page needs it.
  engine ??= import('elkjs/lib/elk.bundled.js').then(m => new m.default());
  return engine;
}

const INNER = {
  'elk.algorithm': 'layered',
  'elk.direction': 'DOWN',
  'elk.padding': `[top=${PAD.top},left=${PAD.left},bottom=${PAD.bottom},right=${PAD.right}]`,
  'elk.spacing.nodeNode': '24',
  'elk.spacing.componentComponent': '32',
  'elk.layered.spacing.nodeNodeBetweenLayers': '44',
  'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
  'elk.layered.wrapping.strategy': 'MULTI_EDGE',
  'elk.aspectRatio': '1.6',
};

// Between groups, network-simplex placement keeps the bundles short and mostly vertical
// (compared on the benders graph: 15% narrower than the default placement).
const OUTER = {
  'elk.algorithm': 'layered',
  'elk.direction': 'DOWN',
  'elk.spacing.nodeNode': '40',
  'elk.spacing.componentComponent': '64',
  'elk.layered.spacing.nodeNodeBetweenLayers': '70',
  'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
};

const GAP = 24;

/** Pills of the namespaces lane: rows, in the lane's order. */
function rows(ids: string[], sizes: Sizes, maxWidth = 1100): Record<string, Point> {
  const out: Record<string, Point> = {};
  let x = PAD.left, y = PAD.top, rowH = 0;
  for (const id of ids) {
    const s = sizes.get(id)!;
    if (x > PAD.left && x + s.w > maxWidth) {
      x = PAD.left;
      y += rowH + 12;
      rowH = 0;
    }
    out[id] = { x, y };
    x += s.w + 12;
    rowH = Math.max(rowH, s.h);
  }
  return out;
}

/** Positions of a group's visible nodes, relative to the group's origin. */
async function layoutGroup(model: Model, group: Group, sizes: Sizes, hidden: Set<string>) {
  const ids = group.nodes.filter(id => !hidden.has(id));
  if (group.kind === 'namespaces') return rows(ids, sizes);
  if (ids.length === 0) return {};
  // ELK gets plain ids; class names are not guaranteed to be valid ELK identifiers.
  const key = new Map(ids.map((id, i) => [id, `n${i}`]));
  const graph: ElkNode = {
    id: 'group',
    layoutOptions: INNER,
    children: ids.map(id => ({ id: key.get(id)!, width: sizes.get(id)!.w, height: sizes.get(id)!.h })),
    edges: model.edges
      .filter(e => key.has(e.source) && key.has(e.target))
      .map((e, i) => ({ id: `e${i}`, sources: [key.get(e.source)!], targets: [key.get(e.target)!] })),
  };
  const res = await (await elk()).layout(graph);
  const out: Record<string, Point> = {};
  for (const c of res.children ?? []) out[ids[Number(c.id.slice(1))]] = { x: c.x ?? 0, y: c.y ?? 0 };
  return out;
}

/** A fresh layout of everything. */
export async function layoutAll(
  model: Model,
  sizes: Sizes,
  collapsed: Set<string>,
  hidden: Set<string>,
): Promise<Layout> {
  const nodes: Record<string, Point> = {};
  const gids = [...model.groups.keys()];
  const boxes = new Map<string, { w: number; h: number }>();
  for (const g of model.groups.values()) {
    const inner = await layoutGroup(model, g, sizes, hidden);
    Object.assign(nodes, inner);
    const box = groupBox(model, g, { groups: { [g.id]: { x: 0, y: 0 } }, nodes: inner }, sizes, collapsed, hidden)!;
    boxes.set(g.id, { w: box.w, h: box.h });
  }
  const pairs = new Set<string>();
  for (const e of [...model.edges, ...model.nsEdges]) {
    const a = model.nodes.get(e.source)!.group;
    const b = model.nodes.get(e.target)!.group;
    if (a !== b) pairs.add(`${gids.indexOf(a)}>${gids.indexOf(b)}`);
  }
  const res = await (await elk()).layout({
    id: 'root',
    layoutOptions: OUTER,
    children: gids.map((g, i) => ({ id: `g${i}`, width: boxes.get(g)!.w, height: boxes.get(g)!.h })),
    edges: [...pairs].sort().map((p, i) => {
      const [a, b] = p.split('>');
      return { id: `p${i}`, sources: [`g${a}`], targets: [`g${b}`] };
    }),
  });
  const groups: Record<string, Point> = {};
  for (const c of res.children ?? []) groups[gids[Number(c.id.slice(1))]] = { x: c.x ?? 0, y: c.y ?? 0 };
  return { groups, nodes };
}

/** Keeps every saved position and places what has none: a new group goes to the right of
 * everything, a new node takes the next free row of its group. Returns the nodes it placed. */
export async function placeMissing(
  model: Model,
  layout: Layout,
  sizes: Sizes,
  hidden: Set<string>,
): Promise<{ layout: Layout; placed: string[] }> {
  const groups = { ...layout.groups };
  const nodes = { ...layout.nodes };
  const placed: string[] = [];
  const noneCollapsed = new Set<string>();
  for (const g of model.groups.values()) {
    if (groups[g.id]) continue;
    const inner = await layoutGroup(model, g, sizes, hidden);
    const known = [...model.groups.values()]
      .map(o => groupBox(model, o, { groups, nodes }, sizes, noneCollapsed, hidden))
      .filter(b => b !== null);
    const all = unionBox(known);
    groups[g.id] = all ? { x: all.x + all.w + 80, y: all.y } : { x: 0, y: 0 };
    Object.assign(nodes, inner);
    placed.push(...Object.keys(inner));
  }
  for (const g of model.groups.values()) {
    const missing = g.nodes.filter(id => !nodes[id] && !hidden.has(id));
    if (missing.length === 0) continue;
    const present = g.nodes.filter(id => nodes[id] && !hidden.has(id));
    let y = present.length ? Math.max(...present.map(id => nodes[id].y + sizes.get(id)!.h)) + GAP : PAD.top;
    const right = present.length ? Math.max(...present.map(id => nodes[id].x + sizes.get(id)!.w)) : 0;
    const width = Math.max(right - PAD.left, 520);
    let x = PAD.left, rowH = 0;
    for (const id of missing) {
      const s = sizes.get(id)!;
      if (x > PAD.left && x + s.w > PAD.left + width) {
        x = PAD.left;
        y += rowH + GAP;
        rowH = 0;
      }
      nodes[id] = { x, y };
      x += s.w + GAP;
      rowH = Math.max(rowH, s.h);
      placed.push(id);
    }
  }
  return { layout: { groups, nodes }, placed };
}

/** Saved positions that still apply: the group exists and the node is still in it. */
export function fromSaved(model: Model, saved: KgSavedLayout): Layout {
  const groups: Record<string, Point> = {};
  for (const g of saved.groups ?? []) if (model.groups.has(g.id)) groups[g.id] = { x: g.x, y: g.y };
  const nodes: Record<string, Point> = {};
  for (const n of saved.nodes ?? []) {
    if (model.nodes.get(n.id)?.group === n.group && groups[n.group]) nodes[n.id] = { x: n.x, y: n.y };
  }
  return { groups, nodes };
}

export function toSaved(model: Model, layout: Layout) {
  const round = (v: number) => Math.round(v * 10) / 10;
  return {
    groups: Object.entries(layout.groups)
      .filter(([id]) => model.groups.has(id))
      .map(([id, p]) => ({ id, x: round(p.x), y: round(p.y) })),
    nodes: Object.entries(layout.nodes)
      .filter(([id]) => model.nodes.has(id))
      .map(([id, p]) => ({ id, group: model.nodes.get(id)!.group, x: round(p.x), y: round(p.y) })),
  };
}
