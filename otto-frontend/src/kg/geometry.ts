// Sizes of what the canvas draws, group boxes, and edge routing.

import type { GNode, Group, Model } from './model';
import { orderedMethods } from './model';
import type { Point } from './types';

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Inside a group box: room for the header above the cards, padding around them. */
export const PAD = { left: 16, right: 16, top: 44, bottom: 16 };
export const CARD_H = 58;
export const ROW_H = 18;
export const MAX_ATTR_ROWS = 10;
export const MAX_METHOD_ROWS = 14;
export const PILL_H = 32;
export const GROUP_CARD_H = 58;

const FONT = "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
let ctx: CanvasRenderingContext2D | null = null;

export function textWidth(text: string, weight: number, size: number): number {
  ctx ??= document.createElement('canvas').getContext('2d');
  if (!ctx) return text.length * size * 0.6;
  ctx.font = `${weight} ${size}px ${FONT}`;
  return ctx.measureText(text).width;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Second line of a class card: namespace, then member counts. */
export function cardSubtitle(node: GNode): string {
  const c = node.cls!;
  if (c.stub) return 'not extracted yet';
  const ns = c.namespace ? `${c.namespace}:: · ` : '';
  return `${ns}ƒ ${c.methods.length} · ◆ ${c.attributes.length}`;
}

/** Rows of an expanded card: capped lists plus a "N more" row each. */
export function compartmentRows(node: GNode) {
  const c = node.cls!;
  const attrs = c.attributes.slice(0, MAX_ATTR_ROWS);
  const methods = orderedMethods(c).slice(0, MAX_METHOD_ROWS);
  return {
    attrs,
    methods,
    moreAttrs: c.attributes.length - attrs.length,
    moreMethods: c.methods.length - methods.length,
  };
}

export function nodeSize(node: GNode, expanded: boolean): { w: number; h: number } {
  if (node.type === 'namespace') {
    return { w: clamp(54 + textWidth(node.label, 500, 13) + 26, 110, 360), h: PILL_H };
  }
  // Paddings, badge, gaps and the expand button around the name; the subtitle is indented.
  const chip = node.cls!.template_params ? 36 : 0;
  const title = 86 + chip + textWidth(node.label, 600, 14);
  const sub = 58 + textWidth(cardSubtitle(node), 400, 12);
  const w = clamp(Math.max(title, sub), 150, 360);
  if (!expanded || node.cls!.stub) return { w, h: CARD_H };
  const r = compartmentRows(node);
  const attrRows = r.attrs.length + (r.moreAttrs > 0 ? 1 : 0);
  const methodRows = r.methods.length + (r.moreMethods > 0 ? 1 : 0);
  const h = CARD_H + (attrRows ? attrRows * ROW_H + 10 : 0) + (methodRows ? methodRows * ROW_H + 10 : 0) + 4;
  return { w: Math.max(w, 380), h };
}

export function collapsedGroupSize(group: Group): { w: number; h: number } {
  return { w: clamp(56 + textWidth(group.label, 700, 14) + 30, 200, 380), h: GROUP_CARD_H };
}

export type Sizes = Map<string, { w: number; h: number }>;

export interface Layout {
  /** Group origins, canvas coordinates. */
  groups: Record<string, Point>;
  /** Node positions relative to their group's origin. */
  nodes: Record<string, Point>;
}

/** A group's box: the collapsed card, or the bounding box of its visible nodes plus padding. */
export function groupBox(
  model: Model,
  group: Group,
  layout: Layout,
  sizes: Sizes,
  collapsed: Set<string>,
  hidden: Set<string>,
): Box | null {
  const origin = layout.groups[group.id];
  if (!origin) return null;
  if (collapsed.has(group.id)) return { ...origin, ...collapsedGroupSize(group) };
  let w = PAD.left + textWidth(group.label, 700, 14) + 120;
  let h = PAD.top + 28;
  for (const id of group.nodes) {
    const p = layout.nodes[id];
    if (!p || hidden.has(id) || !model.nodes.has(id)) continue;
    const s = sizes.get(id)!;
    w = Math.max(w, p.x + s.w + PAD.right);
    h = Math.max(h, p.y + s.h + PAD.bottom);
  }
  return { x: origin.x, y: origin.y, w, h };
}

/** Moves a group's origin so its box hugs its nodes again (after a drag), without moving
 * anything on screen. Returns the new layout, or the same one when nothing changed. */
export function tighten(group: Group, layout: Layout, hidden: Set<string>): Layout {
  const origin = layout.groups[group.id];
  const placed = group.nodes.filter(id => layout.nodes[id] && !hidden.has(id));
  if (!origin || placed.length === 0) return layout;
  const dx = Math.min(...placed.map(id => layout.nodes[id].x)) - PAD.left;
  const dy = Math.min(...placed.map(id => layout.nodes[id].y)) - PAD.top;
  if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return layout;
  const nodes = { ...layout.nodes };
  for (const id of group.nodes) {
    if (nodes[id]) nodes[id] = { x: nodes[id].x - dx, y: nodes[id].y - dy };
  }
  return { groups: { ...layout.groups, [group.id]: { x: origin.x + dx, y: origin.y + dy } }, nodes };
}

export interface Route {
  d: string;
  mid: Point;
}

/** A curve from box `a` to box `b`. Ends sit on the facing sides; when the boxes overlap on
 * that axis both ends share the overlap's middle (a straight line), otherwise each end leans
 * toward the other box, so several edges into one box don't pile their arrowheads up. */
export function route(a: Box, b: Box, offset = 0): Route {
  const gapX = Math.max(b.x - (a.x + a.w), a.x - (b.x + b.w));
  const gapY = Math.max(b.y - (a.y + a.h), a.y - (b.y + b.h));
  const acx = a.x + a.w / 2, acy = a.y + a.h / 2;
  const bcx = b.x + b.w / 2, bcy = b.y + b.h / 2;
  const vertical = gapX < 0 ? true : gapY < 0 ? false : gapY >= gapX * 0.6;
  const r = 14;
  let p1: Point, p2: Point, c1: Point, c2: Point;
  if (vertical) {
    const down = bcy >= acy;
    const lo = Math.max(a.x, b.x) + r, hi = Math.min(a.x + a.w, b.x + b.w) - r;
    const x1 = lo <= hi ? (lo + hi) / 2 : clamp(bcx, a.x + r, a.x + a.w - r);
    const x2 = lo <= hi ? (lo + hi) / 2 : clamp(acx, b.x + r, b.x + b.w - r);
    p1 = { x: x1 + offset, y: down ? a.y + a.h : a.y };
    p2 = { x: x2 + offset, y: down ? b.y : b.y + b.h };
    const k = Math.max(24, Math.abs(p2.y - p1.y) * 0.45) * (down ? 1 : -1);
    c1 = { x: p1.x, y: p1.y + k };
    c2 = { x: p2.x, y: p2.y - k };
  } else {
    const right = bcx >= acx;
    const lo = Math.max(a.y, b.y) + r, hi = Math.min(a.y + a.h, b.y + b.h) - r;
    const y1 = lo <= hi ? (lo + hi) / 2 : clamp(bcy, a.y + r, a.y + a.h - r);
    const y2 = lo <= hi ? (lo + hi) / 2 : clamp(acy, b.y + r, b.y + b.h - r);
    p1 = { x: right ? a.x + a.w : a.x, y: y1 + offset };
    p2 = { x: right ? b.x : b.x + b.w, y: y2 + offset };
    const k = Math.max(24, Math.abs(p2.x - p1.x) * 0.45) * (right ? 1 : -1);
    c1 = { x: p1.x + k, y: p1.y };
    c2 = { x: p2.x - k, y: p2.y };
  }
  return {
    d: `M${p1.x},${p1.y} C${c1.x},${c1.y} ${c2.x},${c2.y} ${p2.x},${p2.y}`,
    mid: { x: (p1.x + 3 * c1.x + 3 * c2.x + p2.x) / 8, y: (p1.y + 3 * c1.y + 3 * c2.y + p2.y) / 8 },
  };
}

export function unionBox(boxes: Box[]): Box | null {
  if (boxes.length === 0) return null;
  const x = Math.min(...boxes.map(b => b.x));
  const y = Math.min(...boxes.map(b => b.y));
  const right = Math.max(...boxes.map(b => b.x + b.w));
  const bottom = Math.max(...boxes.map(b => b.y + b.h));
  return { x, y, w: right - x, h: bottom - y };
}
