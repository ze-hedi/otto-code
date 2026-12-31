// The saved view of each graph lives in this browser's localStorage: no server keeps it.
import type { KgSavedLayout } from './types';

type Saved = KgSavedLayout & { settings?: { manual?: boolean } };
const key = (graph: string) => `meri-code-web:layout:${graph}`;

export function loadLayout(graph: string): Saved | null {
  try {
    const raw = localStorage.getItem(key(graph));
    return raw ? (JSON.parse(raw) as Saved) : null;
  } catch {
    return null;
  }
}

/** Sets the fields given, keeping the others, like the backend's PUT /layout did. */
export function saveLayout(graph: string, patch: Partial<Saved>): void {
  try {
    localStorage.setItem(key(graph), JSON.stringify({ ...loadLayout(graph), ...patch, updated_at: new Date().toISOString() }));
  } catch {}
}
