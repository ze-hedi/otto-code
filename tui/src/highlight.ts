import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import c from "highlight.js/lib/languages/c";
import cpp from "highlight.js/lib/languages/cpp";
import csharp from "highlight.js/lib/languages/csharp";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import dockerfile from "highlight.js/lib/languages/dockerfile";
import go from "highlight.js/lib/languages/go";
import ini from "highlight.js/lib/languages/ini";
import java from "highlight.js/lib/languages/java";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import makefile from "highlight.js/lib/languages/makefile";
import markdown from "highlight.js/lib/languages/markdown";
import php from "highlight.js/lib/languages/php";
import python from "highlight.js/lib/languages/python";
import ruby from "highlight.js/lib/languages/ruby";
import rust from "highlight.js/lib/languages/rust";
import sql from "highlight.js/lib/languages/sql";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";

// Only the languages below are bundled; everything else highlights as plain text.
const LANGUAGES = { bash, c, cpp, csharp, css, diff, dockerfile, go, ini, java, javascript, json, makefile, markdown, php, python, ruby, rust, sql, typescript, xml, yaml };
const REGISTERED = new Set<string>();
for (const [id, language] of Object.entries(LANGUAGES)) {
  hljs.registerLanguage(id, language);
  REGISTERED.add(id);
}

/** Pathological input guard: above this many lines the text is left as-is. */
const MAX_LINES = 400;
const RESET = "\x1b[39m";

// VS Code Dark+ foregrounds, keyed by hljs class name (without the hljs- prefix).
const COLOR_HEX: Record<string, string> = {
  keyword: "#569cd6", "meta-keyword": "#569cd6", "selector-tag": "#569cd6", "template-tag": "#569cd6", doctag: "#569cd6",
  built_in: "#4ec9b0", type: "#4ec9b0", "class-title": "#4ec9b0", link: "#4ec9b0",
  string: "#ce9178", char: "#ce9178", attr: "#ce9178", attribute: "#ce9178", "selector-attr": "#ce9178", "meta-string": "#ce9178",
  number: "#b5cea8", literal: "#b5cea8", symbol: "#b5cea8", bullet: "#b5cea8", section: "#b5cea8", addition: "#b5cea8", "variable-constant": "#b5cea8",
  comment: "#6a9955", quote: "#6a9955",
  title: "#dcdcaa", function: "#dcdcaa", "title-function": "#dcdcaa", "title-class": "#dcdcaa",
  variable: "#9cdcfe", "variable-language": "#9cdcfe", params: "#9cdcfe", property: "#9cdcfe", "attr-name": "#9cdcfe", name: "#9cdcfe", meta: "#9cdcfe",
  regexp: "#d16969", "template-variable": "#d16969", subst: "#d16969", "selector-id": "#d16969", "selector-class": "#d16969",
  deletion: "#f14c4c",
};
// `operator` / `punctuation` and unknown classes get no color: they inherit the enclosing one.
const COLORS: Record<string, string> = Object.fromEntries(Object.entries(COLOR_HEX)
  .map(([name, hex]) => [name, `\x1b[38;2;${parseInt(hex.slice(1, 3), 16)};${parseInt(hex.slice(3, 5), 16)};${parseInt(hex.slice(5, 7), 16)}m`]));

const ALIASES: Record<string, string> = {
  typescript: "typescript", ts: "typescript", tsx: "typescript",
  javascript: "javascript", js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript", node: "javascript",
  bash: "bash", sh: "bash", shell: "bash", zsh: "bash", console: "bash",
  python: "python", py: "python", python3: "python",
  yaml: "yaml", yml: "yaml",
  xml: "xml", html: "xml", htm: "xml", svg: "xml", vue: "xml",
  markdown: "markdown", md: "markdown",
  rust: "rust", rs: "rust",
  ruby: "ruby", rb: "ruby",
  csharp: "csharp", cs: "csharp",
  cpp: "cpp", cc: "cpp", cxx: "cpp", hpp: "cpp", hh: "cpp",
  c: "c", h: "c",
  json: "json", jsonc: "json", json5: "json",
  ini: "ini", toml: "ini",
  diff: "diff", patch: "diff",
  go: "go", java: "java", css: "css", scss: "css", sql: "sql", php: "php",
};

const EXTENSIONS: Record<string, string> = {
  ".ts": "typescript", ".tsx": "typescript",
  ".js": "javascript", ".jsx": "javascript", ".mjs": "javascript", ".cjs": "javascript",
  ".json": "json", ".py": "python",
  ".sh": "bash", ".bash": "bash", ".zsh": "bash",
  ".go": "go", ".rs": "rust", ".java": "java",
  ".c": "c", ".h": "c",
  ".cpp": "cpp", ".cc": "cpp", ".cxx": "cpp", ".hpp": "cpp",
  ".css": "css", ".scss": "css",
  ".html": "xml", ".htm": "xml", ".xml": "xml", ".svg": "xml",
  ".yml": "yaml", ".yaml": "yaml",
  ".md": "markdown", ".sql": "sql", ".rb": "ruby", ".php": "php",
  ".toml": "ini", ".diff": "diff", ".patch": "diff",
};

/** Lowercase/trim a language name or markdown fence info string ("ts title=x") and resolve it to a registered hljs id. */
export function normalizeLanguage(lang?: string): string | undefined {
  const key = lang?.trim().toLowerCase().split(/\s+/)[0];
  if (!key) return undefined;
  const id = ALIASES[key];
  return id && REGISTERED.has(id) ? id : undefined;
}

/** The hljs id for a file path or bare filename, from its extension or a well-known basename. */
export function languageFor(path?: string): string | undefined {
  if (!path) return undefined;
  const base = path.split(/[\\/]/).pop()!.toLowerCase();
  if (base === "dockerfile") return REGISTERED.has("dockerfile") ? "dockerfile" : undefined;
  if (base === "makefile" || base.endsWith(".mk")) return REGISTERED.has("makefile") ? "makefile" : undefined;
  const dot = base.lastIndexOf(".");
  const id = dot < 0 ? undefined : EXTENSIONS[base.slice(dot)];
  return id && REGISTERED.has(id) ? id : undefined;
}

/** The color of the first class token the map knows; unknown classes inherit. */
function colorFor(classes: string): string | null {
  for (const token of classes.split(/\s+/)) {
    const color = token && COLORS[token.replace(/^hljs-/, "").replace(/_$/, "")];
    if (color) return color;
  }
  return null;
}

/** hljs escapes `<`, `>`, `&`, `"` and `'`; undo that in an order that cannot double-decode. */
function unescapeHtml(text: string): string {
  return text
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"").replace(/&#x27;/g, "'").replace(/&#39;/g, "'").replace(/&#x2F;/g, "/")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&amp;/g, "&");
}

/** hljs HTML spans to truecolor ANSI. Every line is self-contained: it ends reset and re-opens its color. */
function ansiFromHtml(html: string): string {
  let out = "";
  let active: string | null = null;
  let lineColored = false;
  const stack: (string | null)[] = [];
  const current = () => stack.length > 0 ? stack[stack.length - 1] : null;
  const paint = (color: string | null) => {
    if (color === active) return;
    out += color ?? RESET;
    active = color;
    if (color !== null) lineColored = true;
  };
  // Callers render one output line at a time, so a styled line always ends reset and the next one re-opens its color.
  const closeLine = () => {
    if (active !== null) { out += RESET; active = null; }
    else if (lineColored && !out.endsWith(RESET)) out += RESET;
    lineColored = false;
  };
  const text = (chunk: string) => {
    const lines = chunk ? unescapeHtml(chunk).split("\n") : [];
    lines.forEach((line, index) => {
      if (index > 0) { closeLine(); out += "\n"; }
      if (!line) return;
      paint(current());
      out += line;
    });
  };
  const tag = /<span class="([^"]*)">|<\/span>/g;
  let last = 0;
  for (let match = tag.exec(html); match; match = tag.exec(html)) {
    text(html.slice(last, match.index));
    last = tag.lastIndex;
    if (match[1] === undefined) stack.pop();
    else stack.push(colorFor(match[1]) ?? current());
    paint(current());
  }
  text(html.slice(last));
  closeLine();
  return out;
}

/** ANSI-colored `text` for a registered language; anything unknown, too long or unhighlightable comes back untouched. */
export function codeToAnsi(text: string, language?: string): string {
  const id = normalizeLanguage(language);
  if (!id || text.split("\n").length > MAX_LINES) return text;
  try {
    return ansiFromHtml(hljs.highlight(text, { language: id, ignoreIllegals: true }).value);
  } catch {
    return text;
  }
}
