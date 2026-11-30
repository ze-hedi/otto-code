/* Shared by the workflow builder canvas and the read-only workflow block view. */

export type HandleSide = 'left' | 'right' | 'top' | 'bottom';

export interface InterfaceItem {
  id: string;
  name: string;
  linkType: string;
  icon: string;
}

export const INTERFACES: InterfaceItem[] = [
  { id: 'delegate',    name: 'Delegate',    linkType: 'One → Many', icon: '🔀' },
  { id: 'forward',     name: 'Forward',     linkType: 'One → One',  icon: '➡️' },
  { id: 'accumulate',  name: 'Accumulate',  linkType: 'Many → One', icon: '🔃' },
  { id: 'route',       name: 'Route',       linkType: 'One → One*', icon: '🔂' },
];

/** Agent and workflow block nodes */
export const NODE_W = 180;
export const NODE_H = 68;
/** Interface nodes */
export const IFACE_SIZE = 56;

export const AGENT_ICON = '\u{1F916}';
export const WORKFLOW_ICON = '\u{1F9E9}';

export function getHandlePos(node: { type: string; x: number; y: number }, side: HandleSide) {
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

export function bezierPath(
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
