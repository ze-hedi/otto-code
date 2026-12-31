import React, { useRef, useState } from "react";
import { Box, Text, useBoxMetrics, useInput, type DOMElement } from "ink";
import type { ContextWindow, SessionStats } from "../../agent_loop/utils/runtime.js";
import type { AgentSettings } from "../../agent_loop/utils/configs.js";

type Cell = string | number;

/** Short token counts keep the tables narrow: 950, 1.2k, 45k, 3.4M. */
export function compact(n: number): string {
  for (const [size, unit] of [[1e9, "B"], [1e6, "M"], [1e3, "k"]] as const) {
    if (n >= size) return `${n / size < 10 ? (n / size).toFixed(1) : Math.round(n / size)}${unit}`;
  }
  return String(n);
}

const percent = (part: number, whole: number) => whole > 0 ? `${Math.round(100 * part / whole)}%` : "–";

/** Pads cells into aligned columns: the first left-aligned, the rest right-aligned. Zero counts show as "·". */
export function layout(head: string[], rows: Cell[][]): string[][] {
  const text = rows.map(row => row.map(cell => typeof cell === "number" ? cell === 0 ? "·" : compact(cell) : cell));
  const widths = head.map((title, column) => Math.max(title.length, ...text.map(row => row[column].length)));
  return [head, ...text].map(row => row.map((cell, column) => column ? cell.padStart(widths[column]) : cell.padEnd(widths[column])));
}

function Table({ head, rows, cursor, total }: { head: string[]; rows: Cell[][]; cursor?: number; total?: Cell[] }) {
  const [title, ...lines] = layout(head, total ? [...rows, total] : rows);
  return <Box flexDirection="column">
    <Text color="gray" wrap="truncate-end">{"  "}{title.join("  ")}</Text>
    {lines.map((cells, index) => {
      const selected = index === cursor;
      const last = total !== undefined && index === lines.length - 1;
      const raw = last ? total : rows[index];
      return <Text key={index} wrap="truncate-end" bold={last}>
        {selected ? <Text color="cyan">❯ </Text> : "  "}
        {cells.map((cell, column) => <Text key={column} color={selected ? "cyan" : undefined} dimColor={raw[column] === 0}>
          {column ? "  " : ""}{cell}
        </Text>)}
      </Text>;
    })}
  </Box>;
}

const BAR = 24;

/** Filled cells of the context bar, clamped to the bar. */
export function barCells(utilization: number | undefined, width = BAR): number {
  return utilization === undefined ? 0 : Math.max(0, Math.min(width, Math.round(utilization / 100 * width)));
}

function ContextBar({ window, label }: { window: ContextWindow; label: string }) {
  const filled = barCells(window.utilizationPercent);
  const color = (window.utilizationPercent ?? 0) >= 80 ? "red" : (window.utilizationPercent ?? 0) >= 50 ? "yellow" : "green";
  const used = `${window.estimated ? "~" : ""}${window.used.toLocaleString()}`;
  return <Text wrap="truncate-end">
    <Text bold>{label.padEnd(10)}</Text>
    <Text color={color}>{"█".repeat(filled)}</Text><Text color="gray">{"░".repeat(BAR - filled)}</Text>
    <Text>  {used} / {window.capacity?.toLocaleString() ?? "?"}</Text>
    {window.utilizationPercent !== undefined && <Text color={color}>  {window.utilizationPercent.toFixed(1)}%</Text>}
    {window.estimated && <Text color="gray">  (estimated)</Text>}
  </Text>;
}

/** "~3.1k / 64k 5%": a subagent's context in one table cell. */
export function contextCell(window: ContextWindow): string {
  const used = `${window.estimated ? "~" : ""}${compact(window.used)}`;
  const capacity = window.capacity === undefined ? "?" : compact(window.capacity);
  return `${used} / ${capacity}${window.utilizationPercent === undefined ? "" : ` ${Math.round(window.utilizationPercent)}%`}`;
}

const plural = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`;

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return <Box flexDirection="column" marginTop={1}><Text bold>{title}</Text>{children}</Box>;
}

/** One agent's stats: the main session, or a subagent's runs summed. */
function StatsView({ stats, context, contextNote, cursor }: {
  stats: SessionStats; context: ContextWindow; contextNote?: string; cursor: number;
}) {
  const { tokens, summaryTokens } = stats;
  const tokenRow = (name: string, t: SessionStats["tokens"]): Cell[] => [name, t.input, t.output, t.cacheRead, t.cacheWrite, t.total];
  const tools = Object.entries(stats.byTool).sort(([, a], [, b]) => b.calls - a.calls);
  const subagents = Object.entries(stats.subagents);
  const missing = stats.requests - tokens.requestsWithUsage;
  return <>
    <ContextBar window={context} label="Context" />
    {contextNote && <Text color="gray">{" ".repeat(10)}{contextNote}</Text>}
    <Text wrap="truncate-end">
      <Text bold>{"Activity".padEnd(10)}</Text>
      <Text>{plural(stats.chats, "chat")} · {plural(stats.requests, "model call")} · {plural(stats.toolCalls, "tool call")} · {plural(stats.compactions, "compaction")}</Text>
    </Text>

    <Section title="Tokens">
      {tokens.requestsWithUsage + summaryTokens.requestsWithUsage === 0
        ? <Text color="gray">  No usage reported yet</Text>
        : <Table head={["", "Input", "Output", "Cache read", "Cache write", "Total"]}
            rows={[tokenRow("Chat", tokens), ...summaryTokens.requestsWithUsage ? [tokenRow("Summaries", summaryTokens)] : []]} />}
      {tokens.input > 0 && <Text color="gray">  Cache hit {percent(tokens.cacheRead, tokens.input)} of chat input
        {missing > 0 ? ` · ${plural(missing, "model call")} reported no usage` : ""}</Text>}
    </Section>

    <Section title="Tools">
      {tools.length === 0
        ? <Text color="gray">  No tool calls yet</Text>
        : <Table head={["", "Calls", "OK", "Blocked", "Error", "Skipped"]}
            rows={tools.map(([name, t]) => [name, t.calls, t.executed, t.blocked, t.error, t.skipped])}
            total={tools.length > 1 ? ["total", stats.toolCalls, stats.tools.executed, stats.tools.blocked, stats.tools.error, stats.tools.skipped] : undefined} />}
    </Section>

    {subagents.length > 0 && <Section title="Subagents">
      <Table head={["", "Runs", "Model calls", "Tool calls", "Input", "Output", "Context"]} cursor={cursor}
        rows={subagents.map(([name, sub]) => [name, sub.runs, sub.stats.requests, sub.stats.toolCalls,
          sub.stats.tokens.input, sub.stats.tokens.output, contextCell(sub.lastContext)])} />
      <Text color="gray">  Totals over all runs · Context is when the latest run ended</Text>
    </Section>}
  </>;
}

// /stats view; it lives only in the TUI and never reaches the model.
// Subagent rows open that subagent's own stats; nested subagents open the same way.
export function StatsPanel({ stats, context, settings, onClose }: {
  stats: SessionStats;
  context: ContextWindow;
  settings: AgentSettings;
  onClose: () => void;
}) {
  // Subagent names from the main session down to the open view.
  const [path, setPath] = useState<string[]>([]);
  const [cursor, setCursor] = useState(0);
  const viewportRef = useRef<DOMElement | null>(null);
  const contentRef = useRef<DOMElement | null>(null);
  const viewport = useBoxMetrics(viewportRef);
  const content = useBoxMetrics(contentRef);
  const [scrollTop, setScrollTop] = useState(0);
  const maxScroll = Math.max(0, content.height - viewport.clientHeight);
  const top = Math.min(scrollTop, maxScroll);
  const scroll = (delta: number) => setScrollTop(Math.max(0, Math.min(maxScroll, top + delta)));

  const open = path.reduce<{ stats: SessionStats; context: ContextWindow; runs?: number }>(
    (view, name) => ({ ...view.stats.subagents[name], context: view.stats.subagents[name].lastContext }),
    { stats, context });
  const names = Object.keys(open.stats.subagents);
  const go = (next: string[], row = 0) => { setPath(next); setCursor(row); setScrollTop(0); };

  useInput((_, key) => {
    const page = Math.max(1, viewport.clientHeight - 1);
    if (key.pageUp) scroll(-page);
    else if (key.pageDown) scroll(page);
    else if (key.upArrow) names.length ? setCursor(current => (current - 1 + names.length) % names.length) : scroll(-1);
    else if (key.downArrow) names.length ? setCursor(current => (current + 1) % names.length) : scroll(1);
    else if (key.return && names[cursor]) go([...path, names[cursor]]);
    else if (key.escape || key.leftArrow) {
      if (!path.length) return onClose();
      const parent = path.slice(0, -1);
      const parentStats = parent.reduce((view, name) => view.subagents[name].stats, stats);
      go(parent, Math.max(0, Object.keys(parentStats.subagents).indexOf(path[path.length - 1])));
    }
  });

  const model = path.length === 0 ? settings.model
    : path.length === 1 ? settings.subagents?.find(subagent => subagent.name === path[0])?.model : undefined;
  const help = [names.length ? "↑↓ choose subagent · Enter open" : "↑↓ scroll", maxScroll > 0 ? "PgUp/PgDn scroll" : "",
    path.length ? "Esc back" : "Esc close"].filter(Boolean).join(" · ");

  return <Box flexDirection="column" flexGrow={1} flexShrink={1} minHeight={1} overflow="hidden" borderStyle="single" borderColor="gray" paddingX={1}>
    <Box flexShrink={0}><Text wrap="truncate-end">
      {path.length ? <><Text color="gray">Stats › </Text><Text bold>{path.join(" › ")}</Text></> : <Text bold>Session stats</Text>}
      <Text color="gray">{[model, open.runs !== undefined ? plural(open.runs, "run") + ", summed" : ""].filter(Boolean).map(part => ` · ${part}`).join("")}</Text>
    </Text></Box>
    <Box ref={viewportRef} flexDirection="column" flexGrow={1} flexShrink={1} minHeight={1} overflow="hidden" contentOffsetY={top}>
      <Box ref={contentRef} flexDirection="column" flexShrink={0} paddingTop={1}>
        <StatsView stats={open.stats} context={open.context} contextNote={path.length ? "when its latest run ended" : undefined} cursor={cursor} />
      </Box>
    </Box>
    <Box flexShrink={0}><Text color="gray" wrap="truncate-end">{help}</Text></Box>
  </Box>;
}
