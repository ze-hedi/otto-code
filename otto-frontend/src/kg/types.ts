// Shapes of the knowledge graph service's payloads (mcp/servers/knowledge-graph, proxied by the
// backend at /knowledge-graphs) and of the graph page's saved layout.

export const API = `http://${process.env.OTTO_NODE_ADDR}/knowledge-graphs`;

export type UseKind = 'inherits' | 'implements' | 'member' | 'signature' | 'body';
/** Strongest coupling first: an edge with several kinds is drawn as its first enabled one. */
export const KINDS: UseKind[] = ['inherits', 'implements', 'member', 'signature', 'body'];

export type Visibility = 'public' | 'protected' | 'private';

export interface KgMethod {
  name: string;
  signature: string;
  return_type: string;
  visibility: Visibility;
  file: string;
  line: number;
  decl_file?: string | null;
  decl_line?: number | null;
  description: string;
}

export interface KgAttribute {
  name: string;
  type: string;
  visibility: Visibility;
  file: string;
  line: number;
  description: string;
}

export interface KgClass {
  qualified_name: string;
  name: string;
  namespace?: string;
  /** `service`: a function outside any class. */
  kind?: 'class' | 'struct' | 'interface' | 'service';
  file?: string;
  line?: number;
  description?: string;
  template_params?: string;
  /** A USES target that has not been extracted yet. */
  stub?: boolean;
  updated_at?: string;
  methods: KgMethod[];
  attributes: KgAttribute[];
  /** Namespaces the class's code uses. */
  namespaces: string[];
}

export interface KgUse {
  source: string;
  target: string;
  kinds: UseKind[];
}

export interface KgNamespace {
  name: string;
  users: number;
  /** Declared in the repository (a project namespace), as opposed to a library's. */
  declared: boolean;
}

export interface KgGraphInfo {
  name: string;
  source_root: string;
  commit?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface KgGraphSummary extends KgGraphInfo {
  stats: { classes: number; stubs: number; methods: number; attributes: number };
}

export interface KgOverview {
  graph: KgGraphInfo;
  /** Where the repository's HEAD stands against the synced commit; null if not a git repo. */
  repo: { head: string; behind: number | null } | null;
  classes: KgClass[];
  uses: KgUse[];
  namespaces: KgNamespace[];
}

export interface KgSource {
  file: string;
  line: number;
  start: number;
  lines: string[];
  total: number;
}

/** The one-letter badge drawn before a node's name. */
export function badgeLetter(c?: Pick<KgClass, 'kind' | 'stub'>): string {
  if (c?.stub) return '?';
  return { struct: 'S', interface: 'I', service: 'ƒ' }[c?.kind ?? ''] ?? 'C';
}

export type CrossMode = 'bundled' | 'individual' | 'hidden';

export interface KgSettings {
  kinds: Record<UseKind, boolean>;
  /** How USES edges between two folders are drawn. */
  cross: CrossMode;
  /** Draw every Class -> Namespace link, not only the focused ones. */
  nsLinks: boolean;
}

export const DEFAULT_SETTINGS: KgSettings = {
  kinds: { inherits: true, implements: true, member: true, signature: true, body: true },
  cross: 'bundled',
  nsLinks: false,
};

export interface Point {
  x: number;
  y: number;
}

/** The backend's kg_layouts document. */
export interface KgSavedLayout {
  groups?: { id: string; x: number; y: number }[];
  nodes?: { id: string; group: string; x: number; y: number }[];
  collapsed?: string[];
  expanded?: string[];
  hidden?: string[];
  settings?: Partial<KgSettings>;
  last_seen?: string;
}
