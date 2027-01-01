import React, { memo, useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState, type ReactNode } from "react";
import { Box, Text, measureElement, useApp, useBoxMetrics, useInput, useWindowSize, type DOMElement } from "ink";
import TextInput from "ink-text-input";
import type { ContextWindow } from "../../agent_loop/utils/runtime.js";
import { sessionsDir, type Block, type Exchange } from "./session.js";
import type { AgentSession } from "./agent-session.js";
import { Markdown } from "./markdown.js";
import { Banner } from "./banner.js";
import { AgentsPanel } from "./agent-info.js";
import { AgentBar, AgentPicker } from "./agent-bar.js";
import { StatsPanel } from "./stats-panel.js";
import { SessionsPanel } from "./sessions-panel.js";
import { COMMANDS, completeCommand, moveHighlight, startingHighlight, suggestCommands } from "./commands.js";
import { CommandSuggest } from "./command-suggest.js";
import { loadModelOptions, modelContextWindow, saveAgentModel, saveAgentEffort, saveAgentMaxTokens } from "./agent-config.js";
import type { AgentSettings } from "../../agent_loop/utils/configs.js";
import { EditView, WriteView } from "./code-view.js";
import { QuestionPrompt, QuestionsView, readQuestions } from "./question-view.js";
import { readAnswers, type Answers, type Question } from "./question-tool.js";
import type { ToolCall } from "../../agent_loop/utils/runtime.js";
import type { ApprovalAnswer } from "../../agent_loop/utils/guardrails.js";
import { bashPrefix } from "../../agent_loop/utils/bash-rules.js";

/** Lets the agent's approval guardrail ask the user through the TUI. */
/** agent names who is asking ("kg › class_extractor"); it is undefined for a lone main agent. */
export interface ApprovalBridge { request: (call: ToolCall, signal?: AbortSignal, agent?: string) => Promise<ApprovalAnswer> }
type Approval = { call: ToolCall; agent?: string; resolve: (answer: ApprovalAnswer) => void };
/** Lets ask_user put its questions to the user through the TUI; undefined answers mean the user closed them. */
export interface QuestionBridge { ask: (questions: Question[], signal?: AbortSignal, agent?: string) => Promise<Answers | undefined> }
type Asking = { id: number; questions: Question[]; agent?: string; resolve: (answers: Answers | undefined) => void };

type ToolBlock = Extract<Block, { kind: "tool" }>;
type ScrollPanel = { node: DOMElement; move: (delta: number) => void; pageSize: number };

function contextLabel(window: ContextWindow): string {
  const used = `${window.estimated ? "~" : ""}${window.used.toLocaleString()}`;
  const capacity = window.capacity?.toLocaleString() ?? "?";
  const percent = window.utilizationPercent === undefined ? "" : ` (${window.utilizationPercent.toFixed(1)}%)`;
  return `Context ${used} / ${capacity} tokens${percent}`;
}

function toolSummary(block: ToolBlock): string {
  const args = block.args && typeof block.args === "object" ? block.args as Record<string, unknown> : {};
  const detail = args.task ?? args.path ?? args.command ?? args.goal ?? "";
  const line = String(detail).split("\n")[0];
  return line.length > 72 ? `${line.slice(0, 72)}…` : line;
}

function SubagentPanel({ block, register }: { block: ToolBlock; register: (panel: ScrollPanel | null) => void }) {
  const { rows } = useWindowSize();
  const viewportRef = useRef<DOMElement | null>(null);
  const contentRef = useRef<DOMElement | null>(null);
  const viewport = useBoxMetrics(viewportRef);
  const content = useBoxMetrics(contentRef);
  const [requestedTop, setRequestedTop] = useState<number | null>(null);
  const maxScroll = Math.max(0, content.height - viewport.clientHeight);
  const scrollTop = requestedTop === null ? maxScroll : Math.min(requestedTop, maxScroll);
  const move = (delta: number) => {
    setRequestedTop(previous => {
      const current = previous === null ? maxScroll : Math.min(previous, maxScroll);
      const next = Math.max(0, Math.min(maxScroll, current + delta));
      return next >= maxScroll ? null : next;
    });
  };
  const panelHeight = Math.max(4, Math.min(7, Math.floor(rows / 3)));

  return <Box ref={node => { viewportRef.current = node; register(node ? { node, move, pageSize: Math.max(1, viewport.clientHeight - 1) } : null); }}
    flexDirection="column" marginLeft={2} height={panelHeight}
    flexShrink={0} overflow="hidden" contentOffsetY={scrollTop}>
    <Box ref={contentRef} flexDirection="column" flexShrink={0} paddingX={1}>
      {block.child?.length === 0 && <Text color="gray">Starting…</Text>}
      {block.child?.map((child, index) => child.kind === "tool"
        ? <Box key={`${child.id}:${index}`} flexDirection="column" marginBottom={1}>
            <Text color={child.status === "error" ? "red" : "magenta"}>▸ {child.name} <Text dimColor>{toolSummary(child)} · {child.status}</Text></Text>
            {child.output !== undefined && <Text color="gray">{child.output}</Text>}
          </Box>
        : <ResultBlock key={index} block={child} />)}
      {block.status === "error" && block.output !== undefined && <Text color="red">{block.output}</Text>}
    </Box>
  </Box>;
}

function ToolBox({ block, expanded, selected, register, registerPanel }: {
  block: ToolBlock;
  expanded: boolean;
  selected: boolean;
  register: (node: DOMElement | null) => void;
  registerPanel: (panel: ScrollPanel | null) => void;
}) {
  const [spinnerFrame, setSpinnerFrame] = useState(0);
  useEffect(() => {
    if (block.child === undefined || block.status !== "running") return;
    const timer = setInterval(() => setSpinnerFrame(frame => (frame + 1) % 4), 120);
    return () => clearInterval(timer);
  }, [block.child !== undefined, block.status]);
  const color = block.status === "error" ? "red" : block.status === "done" ? "green" : "magenta";
  const showDetails = expanded;
  const marker = block.child !== undefined && block.status === "running"
    ? ["◐", "◓", "◑", "◒"][spinnerFrame] : showDetails ? "▾" : "▸";
  const args = block.args as Record<string, unknown> | undefined;
  const asked = block.name === "ask_user" ? readQuestions(block.args) : undefined;
  const answers = asked && block.status === "done" && block.output ? readAnswers(block.output) : [];
  const code = asked ? <QuestionsView questions={asked} answers={answers.length ? answers : undefined} expanded={showDetails} />
    : block.name === "edit" && typeof args?.oldText === "string" && typeof args.newText === "string"
    ? <EditView path={typeof args.path === "string" ? args.path : undefined} oldText={args.oldText} newText={args.newText} done={block.status === "done"} expanded={showDetails} />
    : block.name === "write" && typeof args?.content === "string"
      ? <WriteView path={typeof args.path === "string" ? args.path : undefined} content={args.content} expanded={showDetails} />
      : null;
  return <Box flexDirection="column" paddingLeft={1} marginBottom={1}>
    <Box ref={register}><Text color={selected ? "cyan" : color}>{marker} {block.name} <Text color="gray">{asked ? "" : toolSummary(block)}</Text> <Text dimColor>{block.status}</Text></Text></Box>
    {showDetails && block.child !== undefined && <SubagentPanel block={block} register={registerPanel} />}
    {code && <Box flexDirection="column" paddingLeft={2}>
      {code}
      {/* Answers show in the view above; a closed or failed ask_user shows its output. */}
      {(showDetails || asked) && block.output !== undefined && !answers.length && <Text color={block.status === "error" ? "red" : "gray"}>{block.output || "(empty)"}</Text>}
    </Box>}
    {showDetails && block.name === "compact" && <Box paddingLeft={2}><Markdown>{block.output ?? ""}</Markdown></Box>}
    {showDetails && !code && block.name !== "compact" && block.child === undefined && <Box flexDirection="column" paddingLeft={2}>
      <Text color="gray">Arguments</Text>
      <Text>{JSON.stringify(block.args, null, 2) ?? String(block.args)}</Text>
      {block.output !== undefined && <><Text color="gray">Output</Text><Text color={block.status === "error" ? "red" : undefined}>{block.output || "(empty)"}</Text></>}
    </Box>}
  </Box>;
}

// The bottom margin is what stops consecutive blocks pasting together, matching ToolBox.
function ResultBlock({ block }: { block: Exclude<Block, ToolBlock> }) {
  if (block.kind === "text") return <Box flexDirection="column" marginBottom={1}><Markdown>{block.text}</Markdown></Box>;
  if (block.kind === "thinking") return <Box flexDirection="column" marginBottom={1}><Text color="yellow" dimColor>Thinking</Text><Text color="gray">{block.text}</Text></Box>;
  return <Box flexDirection="column" marginBottom={1}><Text color="yellow">{block.text}</Text></Box>;
}

function ApprovalPrompt({ approval }: { approval: Approval }) {
  const [refusing, setRefusing] = useState(false);
  const [message, setMessage] = useState("");
  const { rows } = useWindowSize();
  const viewportRef = useRef<DOMElement | null>(null);
  const contentRef = useRef<DOMElement | null>(null);
  const viewport = useBoxMetrics(viewportRef);
  const content = useBoxMetrics(contentRef);
  const [scrollTop, setScrollTop] = useState(0);
  const maxScroll = Math.max(0, content.height - viewport.clientHeight);
  const top = Math.min(scrollTop, maxScroll);
  const scroll = (delta: number) => setScrollTop(Math.max(0, Math.min(maxScroll, top + delta)));
  useInput((key, keys) => {
    if (keys.upArrow) return scroll(-1);
    if (keys.downArrow) return scroll(1);
    if (keys.pageUp) return scroll(-Math.max(1, viewport.clientHeight - 1));
    if (keys.pageDown) return scroll(Math.max(1, viewport.clientHeight - 1));
    if (refusing) return;
    if (key === "y") approval.resolve(true);
    if (key === "a") approval.resolve("always");
    if (key === "n") setRefusing(true);
  });
  const { name } = approval.call;
  const args = (approval.call.arguments ?? {}) as Record<string, unknown>;
  const command = name === "bash" && typeof args.command === "string" ? args.command : undefined;
  const always = command === undefined ? `${name} this session` : `\`${bashPrefix(command) ?? command}\` commands this session`;
  // A call to a subagent carries its task; show it as text instead of JSON.
  const task = !["read", "write", "edit", "bash"].includes(name) && typeof args.task === "string" ? args.task : undefined;
  const summary = task !== undefined ? "" : toolSummary({ kind: "tool", id: approval.call.id, name, args, status: "running" } as ToolBlock);
  const detail = command !== undefined ? <Text>{command}</Text>
    : task !== undefined ? <Text>{task}</Text>
    : name === "edit" && typeof args.oldText === "string" && typeof args.newText === "string"
      ? <EditView path={typeof args.path === "string" ? args.path : undefined} oldText={args.oldText} newText={args.newText} done={false} expanded />
      : name === "write" && typeof args.content === "string" ? <WriteView path={typeof args.path === "string" ? args.path : undefined} content={args.content} expanded /> : null;
  return <Box flexDirection="column" paddingX={1} flexShrink={0} borderStyle="round" borderColor="yellow">
    <Text color="yellow" bold>{approval.agent ? `Allow ${approval.agent} to run ${name}?` : task !== undefined ? `Run subagent ${name}?` : `Allow ${name}?`} {command === undefined && <Text color="gray">{summary}</Text>}</Text>
    {/* Long calls scroll inside a box capped at half the screen. */}
    {detail && <Box ref={viewportRef} flexDirection="column" paddingLeft={2} flexShrink={0} overflow="hidden"
      height={Math.min(content.height || 1, Math.max(3, Math.floor(rows / 2)))} contentOffsetY={top}>
      <Box ref={contentRef} flexDirection="column" flexShrink={0}>{detail}</Box>
    </Box>}
    {maxScroll > 0 && <Text color="gray">↑/↓ PgUp/PgDn scroll · {top + viewport.clientHeight}/{content.height} lines</Text>}
    {refusing
      ? <Box><Text color="gray">Message for the agent (Enter to send, empty for none): </Text>
          <TextInput value={message} onChange={setMessage} onSubmit={value => approval.resolve(value.trim() ? { reason: `The user said: ${value.trim()}` } : false)} /></Box>
      : <Text color="gray">y allow · a always allow {always} · n refuse</Text>}
  </Box>;
}

function WaitingIndicator() {
  const [frame, setFrame] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setFrame(previous => (previous + 1) % 4), 120);
    return () => clearInterval(timer);
  }, []);
  return <Text color="cyan">{["◐", "◓", "◑", "◒"][frame]} Working…</Text>;
}

/**
 * Ink wraps and writes every text node on each frame, even scrolled-away ones.
 * An exchange more than a screen away is drawn as blank space of its last measured height instead.
 */
function Offscreen({ content, scrollTop, viewportHeight, pinned, children }: {
  content: unknown;
  scrollTop: number;
  viewportHeight: number;
  pinned: boolean;
  children: ReactNode;
}) {
  const ref = useRef<DOMElement | null>(null);
  const { top, height, hasMeasured } = useBoxMetrics(ref);
  // State, not a ref: saving the height must re-render so a far exchange can turn blank.
  const [measured, setMeasured] = useState<{ content: unknown; height: number } | null>(null);
  const far = top + height < scrollTop - viewportHeight || top > scrollTop + 2 * viewportHeight;
  const hidden = measured?.content === content && hasMeasured && far && !pinned;
  useEffect(() => {
    if (!hidden && hasMeasured && (measured?.content !== content || measured?.height !== height)) setMeasured({ content, height });
  }, [hidden, hasMeasured, content, height, measured]);
  return hidden
    ? <Box ref={ref} height={measured!.height} flexShrink={0} />
    : <Box ref={ref} flexDirection="column" flexShrink={0}>{children}</Box>;
}

// Terminals have no alpha channel, so "translucent white" is a low-contrast grey lift that reads as a tint over a dark background.
const PROMPT_BG = "#333333";

const Transcript = memo(function Transcript({ exchange, waiting, expanded, selected, register, registerPanel }: {
  exchange: Exchange;
  waiting: boolean;
  expanded: Set<string>;
  selected: string | null;
  register: (key: string, node: DOMElement | null) => void;
  registerPanel: (key: string, panel: ScrollPanel | null) => void;
}) {
  return <Box flexDirection="column" marginBottom={1}>
    <Box backgroundColor={PROMPT_BG} paddingX={1} marginBottom={1}>
      <Text color="white" bold>❯ {exchange.prompt}</Text>
    </Box>
    {waiting && exchange.blocks.length === 0 && <WaitingIndicator />}
    {exchange.blocks.map((block, index) => {
      if (block.kind !== "tool") return <ResultBlock key={index} block={block} />;
      const key = `${exchange.id}:${block.id}`;
      return <ToolBox key={key} block={block} expanded={expanded.has(key)} selected={selected === key}
        register={node => register(key, node)} registerPanel={panel => registerPanel(key, panel)} />;
    })}
  </Box>;
});

/**
 * The transcript's top row. null is pinned to the newest output and a number is the row the
 * user scrolled to; a streaming turn is always pinned, so a message sent from a scrolled-up
 * position shows the reply as it arrives. Exported for tests.
 */
export function transcriptTop(requestedTop: number | null, maxScroll: number, streaming: boolean): number {
  return requestedTop === null || streaming ? maxScroll : Math.min(requestedTop, maxScroll);
}

/**
 * Where one scroll leaves the transcript: past the end it follows the output again, and a
 * streaming turn ignores the scroll instead of fighting the stream. Exported for tests.
 */
export function scrollStep(requestedTop: number | null, maxScroll: number, delta: number, streaming: boolean): number | null {
  if (streaming) return requestedTop;
  const current = requestedTop === null ? maxScroll : Math.min(requestedTop, maxScroll);
  const next = Math.max(0, Math.min(maxScroll, current + delta));
  return next >= maxScroll ? null : next;
}

function ChatSpace({ cwd, exchanges, waitingId, onToolFocus, paused = false, onScrolledUp, jumpToEnd }: {
  cwd: string;
  exchanges: Exchange[];
  waitingId: number | null;
  onToolFocus: (focused: boolean) => void;
  paused?: boolean;
  /** Told whether the transcript is away from the newest output, so the input can offer the way back. */
  onScrolledUp?: (scrolledUp: boolean) => void;
  /** Filled with the call that goes back to the newest output, for the button beside the input. */
  jumpToEnd?: { current: () => void };
}) {
  const viewportRef = useRef(null);
  const contentRef = useRef(null);
  const toolRefs = useRef(new Map<string, DOMElement>());
  const panelRefs = useRef(new Map<string, ScrollPanel>());
  const viewport = useBoxMetrics(viewportRef);
  const content = useBoxMetrics(contentRef);
  const { columns } = useWindowSize();
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [selected, setSelected] = useState<string | null>(null);
  const toolBlocks: Map<string, ToolBlock> = new Map(exchanges.flatMap(exchange => exchange.blocks.filter((block): block is ToolBlock => block.kind === "tool")
    .map(block => [`${exchange.id}:${block.id}`, block] as const)));
  const toolKeys = [...toolBlocks.keys()];
  const visible = expanded;
  const toggle = (key: string) => setExpanded(previous => {
    const next = new Set(previous);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  });
  const select = (key: string | null) => {
    setSelected(key);
    onToolFocus(key !== null);
  };
  // null follows the latest output; a number keeps the user's chosen position.
  const [requestedTop, setRequestedTop] = useState<number | null>(null);
  // A streaming turn owns the view: sending a message jumps back to the end and the
  // transcript follows the newest output until the turn ends, then scrolling works again.
  const streaming = waitingId !== null;
  useEffect(() => {
    if (streaming) setRequestedTop(null);
  }, [streaming]);
  const maxScroll = Math.max(0, content.height - viewport.clientHeight);
  const scrollTop = transcriptTop(requestedTop, maxScroll, streaming);

  const move = (delta: number) => {
    setRequestedTop(previous => scrollStep(previous, maxScroll, delta, streaming));
  };
  const moveRef = useRef(move);
  moveRef.current = move;
  // Away from the end: Ctrl+End, or the ↓ Latest button beside the input, jumps back to it.
  const scrolledUp = requestedTop !== null;
  if (jumpToEnd) jumpToEnd.current = () => setRequestedTop(null);
  useEffect(() => {
    onScrolledUp?.(scrolledUp);
  }, [scrolledUp, onScrolledUp]);
  // The input outlives the transcript when a panel opens, so the button goes away with it.
  useEffect(() => () => onScrolledUp?.(false), [onScrolledUp]);

  useInput((_, key) => {
    const panel = selected ? panelRefs.current.get(selected) : undefined;
    const scroll = panel?.move ?? move;
    const pageSize = panel?.pageSize ?? Math.max(1, viewport.clientHeight - 2);
    if (key.pageUp) scroll(-pageSize);
    else if (key.pageDown) scroll(pageSize);
    else if (key.upArrow) scroll(-3);
    else if (key.downArrow) scroll(3);
    else if (key.home && key.ctrl && !streaming) setRequestedTop(0);
    else if (key.end && key.ctrl && !streaming) setRequestedTop(null);
    else if (key.tab && toolKeys.length) {
      const index = selected === null ? -1 : toolKeys.indexOf(selected);
      const next = key.shift ? (index <= 0 ? null : toolKeys[index - 1]) : (index + 1 >= toolKeys.length ? null : toolKeys[index + 1]);
      select(next);
    } else if (key.return && selected) toggle(selected);
    else if (key.escape && selected) select(null);
  }, { isActive: !paused });

  const registerTool = useCallback((key: string, node: DOMElement | null) => {
    if (node) toolRefs.current.set(key, node);
    else toolRefs.current.delete(key);
  }, []);
  const registerPanel = useCallback((key: string, panel: ScrollPanel | null) => {
    if (panel) panelRefs.current.set(key, panel);
    else panelRefs.current.delete(key);
  }, []);

  const clickRef = useRef((_x: number, _y: number) => {});
  clickRef.current = (x, y) => {
    const viewportNode = viewportRef.current;
    if (!viewportNode) return;
    const area = measureElement(viewportNode);
    const row = y - 1;
    const column = x - 1;
    if (row < area.y || row >= area.y + area.height || column < area.x || column >= area.x + area.width) return;
    for (const [key, node] of toolRefs.current) {
      const box = measureElement(node);
      const top = box.y - scrollTop;
      if (row >= top && row < top + box.height && column >= box.x && column < box.x + box.width) {
        toggle(key);
        return;
      }
    }
  };

  const wheelRef = useRef((_x: number, _y: number, _delta: number) => {});
  wheelRef.current = (x, y, delta) => {
    const viewportNode = viewportRef.current;
    if (!viewportNode) return;
    const area = measureElement(viewportNode);
    const row = y - 1;
    const column = x - 1;
    if (row < area.y || row >= area.y + area.height || column < area.x || column >= area.x + area.width) return;
    for (const panel of panelRefs.current.values()) {
      const box = measureElement(panel.node);
      const top = box.y - scrollTop;
      if (row >= top && row < top + box.height && column >= box.x && column < box.x + box.width) {
        panel.move(delta);
        return;
      }
    }
    moveRef.current(delta);
  };

  useEffect(() => {
    // SGR mouse mode reports wheel events without stealing keyboard focus.
    let pending = "";
    const onData = (chunk: Buffer | string) => {
      const input = (pending + chunk.toString()).slice(-256);
      const pattern = /\x1b\[<(\d+);(\d+);(\d+)([mM])/g;
      for (const match of input.matchAll(pattern)) {
        const button = Number(match[1]);
        if (button === 64 || button === 65) wheelRef.current(Number(match[2]), Number(match[3]), button === 64 ? -3 : 3);
        else if (button === 0 && match[4] === "M") clickRef.current(Number(match[2]), Number(match[3]));
      }
      const remainder = input.replace(pattern, "");
      const last = remainder.lastIndexOf("\x1b[<");
      pending = last >= 0 ? remainder.slice(last) : "";
    };
    process.stdout.write("\x1b[?1000h\x1b[?1006h");
    process.stdin.on("data", onData);
    return () => {
      process.stdin.off("data", onData);
      process.stdout.write("\x1b[?1000l\x1b[?1006l");
    };
  }, []);

  return <Box ref={viewportRef} flexGrow={1} flexShrink={1} minHeight={1} overflow="hidden" contentOffsetY={scrollTop} flexDirection="column">
    <Box ref={contentRef} flexDirection="column" flexShrink={0} paddingX={1} paddingTop={1}>
      {/* The banner is about 16 rows tall; its animation stops once it scrolls away. */}
      <Banner cwd={cwd} animate={scrollTop < 16} />
      {exchanges.length === 0
        ? <Text color="gray">Start a conversation. The agent can read, write, edit, and run bash in this directory.</Text>
        // Keyed by width too: a resize changes wrapping, so saved heights start over.
        : exchanges.map(exchange => <Offscreen key={`${exchange.id}:${columns}`} content={exchange} scrollTop={scrollTop} viewportHeight={viewport.clientHeight}
            pinned={exchange.id === waitingId || (selected?.startsWith(`${exchange.id}:`) ?? false)}>
            <Transcript exchange={exchange} waiting={exchange.id === waitingId} expanded={visible} selected={selected} register={registerTool} registerPanel={registerPanel} />
          </Offscreen>)}
    </Box>
  </Box>;
}

/** Holds the typed text itself, so a keystroke re-renders this line and not the whole transcript. */
export function PromptInput({ restore, onSubmit, focus, placeholder, onSuggestingChange, onJumpToEnd }: {
  restore: { id: number; text: string };
  onSubmit: (message: string) => void;
  focus: boolean;
  placeholder: string;
  onSuggestingChange?: (open: boolean) => void;
  /** Set while the transcript is scrolled away from the end: shows the button back to it. */
  onJumpToEnd?: () => void;
}) {
  const [input, setInput] = useState("");
  // Remounting the input puts its cursor at the end after queued text is restored.
  const [inputKey, setInputKey] = useState(0);
  const [highlight, setHighlight] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const { rows } = useWindowSize();
  const suggestion = suggestCommands(input, highlight, dismissed);
  // Focus decides whether the list is usable at all: a panel, a selected tool row or a popup takes the keyboard.
  const open = suggestion.open && focus;
  // Every text change restarts the list: undismissed, with the highlight on the exact match.
  const change = (value: string) => {
    setInput(value);
    setDismissed(false);
    setHighlight(startingHighlight(value));
  };
  useEffect(() => {
    if (!restore.text) return;
    change([restore.text, input].filter(Boolean).join(" "));
    setInputKey(previous => previous + 1);
    // Only a new restore id fires this; the text typed so far is read when it does.
  }, [restore]);
  useEffect(() => {
    onSuggestingChange?.(open);
  }, [open, onSuggestingChange]);
  // Ctrl+U clears the line, as in a shell. TextInput types the "u" too, and the two listeners run in either order,
  // so the clear waits until both have run; the remount puts the cursor back at the start.
  useInput((key, modifiers) => {
    if (!modifiers.ctrl || key !== "u") return;
    queueMicrotask(() => {
      change("");
      setInputKey(previous => previous + 1);
    });
  }, { isActive: focus });
  // Enter is left to TextInput: its onSubmit checks whether the list is open. Every listener fires,
  // so the transcript's own ↑/↓ and Tab are gated through the `suggesting` flag instead.
  useInput((_input, key) => {
    if (key.upArrow) setHighlight(previous => moveHighlight(previous, -1, suggestion.matches.length));
    else if (key.downArrow) setHighlight(previous => moveHighlight(previous, 1, suggestion.matches.length));
    else if (key.tab && key.shift) setHighlight(previous => moveHighlight(previous, -1, suggestion.matches.length));
    else if (key.tab) {
      const command = suggestion.matches[suggestion.highlight];
      if (!command) return;
      change(completeCommand(command));
      setInputKey(previous => previous + 1);
    }
    else if (key.escape) setDismissed(true);
  }, { isActive: open });
  const endRef = useRef<DOMElement | null>(null);
  const jump = useRef(onJumpToEnd);
  jump.current = onJumpToEnd;
  // SGR mouse mode reports clicks without stealing keyboard focus; the button is the only target here.
  useEffect(() => {
    let pending = "";
    const onData = (chunk: Buffer | string) => {
      const input = (pending + chunk.toString()).slice(-256);
      const pattern = /\x1b\[<0;(\d+);(\d+)M/g;
      for (const match of input.matchAll(pattern)) {
        const node = endRef.current;
        if (!node || !jump.current) continue;
        const [column, row] = [Number(match[1]) - 1, Number(match[2]) - 1];
        const box = measureElement(node);
        if (row >= box.y && row < box.y + box.height && column >= box.x && column < box.x + box.width) jump.current();
      }
      const rest = input.replace(pattern, "");
      const last = rest.lastIndexOf("\x1b[<");
      pending = last >= 0 ? rest.slice(last) : "";
    };
    process.stdin.on("data", onData);
    return () => { process.stdin.off("data", onData); };
  }, []);
  const submit = (value: string) => {
    const trimmed = value.trim();
    if (!trimmed) return;
    // The list is open on a fully typed command too (e.g. "/stats"), so Enter runs the highlighted one.
    const command = open ? suggestion.matches[suggestion.highlight] : undefined;
    setInput("");
    setHighlight(0);
    setDismissed(false);
    onSubmit(command ? `/${command.name}` : trimmed);
  };
  const size = Math.max(3, Math.min(COMMANDS.length, rows - 12));
  return <Box flexDirection="column" flexShrink={0}>
    {open && <CommandSuggest matches={suggestion.matches} cursor={suggestion.highlight}
      start={Math.max(0, Math.min(suggestion.highlight - Math.floor(size / 2), suggestion.matches.length - size))} size={size} />}
    {/* The dropdown's bottom rule is this row's top rule, so the two read as one box. */}
    <Box paddingX={1} flexShrink={0} borderStyle="single" borderColor="gray" borderLeft={false} borderRight={false} borderTop={!open}>
      <Text color="green">❯ </Text><TextInput key={inputKey} value={input} onChange={change} onSubmit={submit} focus={focus} placeholder={placeholder} />
      {onJumpToEnd && <>
        <Box flexGrow={1} />
        <Box ref={endRef} flexShrink={0}><Text backgroundColor="#1f3a5f" color="white" bold> ↓ Latest </Text></Box>
      </>}
    </Box>
  </Box>;
}

/**
 * open: builds another session of the agent at slot, on the saved session at path when there is
 * one, for /sessions. The agent's other sessions keep running.
 */
export function App({ sessions: initialSessions, cwd, approvals, questions, open }: {
  sessions: AgentSession[];
  cwd: string;
  approvals?: ApprovalBridge;
  questions?: QuestionBridge;
  open?: (slot: number, path?: string) => Promise<AgentSession>;
}) {
  const { exit } = useApp();
  const { rows } = useWindowSize();
  const [sessions, setSessions] = useState(initialSessions);
  const [showAgents, setShowAgents] = useState(false);
  const [showStats, setShowStats] = useState(false);
  const [showPicker, setShowPicker] = useState(false);
  const [showSessions, setShowSessions] = useState(false);
  const [toolFocused, setToolFocused] = useState(false);
  // The transcript is scrolled away from the newest output, so the input shows the way back.
  const [scrolledUp, setScrolledUp] = useState(false);
  const jumpToEnd = useRef<() => void>(() => {});
  // The slash-command dropdown is open, so the transcript must not take ↑/↓ and Tab.
  const [suggesting, setSuggesting] = useState(false);
  // The agent on screen; the others keep running behind it.
  const [current, selectSession] = useState(0);
  const session = sessions[current];
  // Sessions are append-only. Remember the outgoing chat for each agent.
  const [lastViewed, setLastViewed] = useState<Record<number, number>>({});
  const setCurrent = (index: number) => {
    setLastViewed(previous => ({ ...previous, [session.slot]: current }));
    selectSession(index);
  };
  // Read the selected session’s buffered transcript during render, then follow its stream.
  const [, rerender] = useReducer((count: number) => count + 1, 0);
  useLayoutEffect(() => {
    const unsubscribe = sessions.map(item =>
      item === session ? item.subscribe(rerender) : item.subscribeStatus(rerender));
    return () => unsubscribe.forEach(stop => stop());
  }, [sessions, session]);
  const ending = useRef(false);
  const [restore, setRestore] = useState({ id: 0, text: "" });

  // Edits made in /agents. A main agent switches from the next message; subagents only change in the config file.
  const updateSettings = (target: AgentSession, change: (settings: AgentSettings) => AgentSettings) => {
    target.settings = change(target.settings);
    target.changed();
  };
  const applyToMain = (target: AgentSession, change: () => void) => {
    try {
      change();
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
    const { model, generation, contextWindow, maxTokens } = target.runtime.getModel();
    target.context = target.runtime.getContextWindow();
    updateSettings(target, previous => ({ ...previous, model, generation, contextWindow, maxTokens }));
    return undefined;
  };
  const [models] = useState(() => { try { return loadModelOptions(); } catch { return []; } });
  const changeModel = (index: number, next: string, subagent?: number) => {
    const target = sessions[index];
    if (subagent === undefined) {
      const error = applyToMain(target, () => target.runtime.setModel(next, modelContextWindow(models, next)));
      if (error || !target.configPath) return error;
    }
    if (!target.configPath) return "Start with --agent <file>.json to save model changes";
    try {
      saveAgentModel(target.configPath, next, subagent);
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
    if (subagent !== undefined) updateSettings(target, previous => ({ ...previous, subagents: previous.subagents?.map((item, i) => i === subagent ? { ...item, model: next } : item) }));
    return undefined;
  };
  const changeEffort = (index: number, next: string, subagent?: number) => {
    const target = sessions[index];
    const effort = next as NonNullable<NonNullable<AgentSettings["generation"]>["reasoningEffort"]>;
    if (subagent === undefined) {
      const error = applyToMain(target, () => target.runtime.setEffort(effort));
      if (error || !target.configPath) return error;
    }
    if (!target.configPath) return "Start with --agent <file>.json to save effort changes";
    try {
      saveAgentEffort(target.configPath, next, subagent);
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
    if (subagent !== undefined) updateSettings(target, previous => ({ ...previous, subagents: previous.subagents?.map((item, i) => i === subagent ? { ...item, reasoningEffort: effort } : item) }));
    return undefined;
  };
  // 0 removes the limit, so the provider default applies; anthropic models reject it and the error shows in the panel.
  const changeMaxTokens = (index: number, maxTokens: number, subagent?: number): string | undefined => {
    const target = sessions[index];
    if (subagent === undefined) {
      const error = applyToMain(target, () => target.runtime.setMaxTokens(maxTokens));
      if (error || !target.configPath) return error;
    }
    if (!target.configPath) return "Start with --agent <file>.json to save max token changes";
    try {
      saveAgentMaxTokens(target.configPath, maxTokens === 0 ? undefined : maxTokens, subagent);
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
    if (subagent !== undefined) updateSettings(target, previous => ({ ...previous, subagents: previous.subagents?.map((item, i) => i === subagent ? { ...item, maxTokens: maxTokens || undefined } : item) }));
    return undefined;
  };

  // Parallel tool calls can wait for approval at once; they are asked one at a time.
  const [approvalQueue, setApprovalQueue] = useState<Approval[]>([]);
  useEffect(() => {
    if (!approvals) return;
    approvals.request = (call, signal, agent) => new Promise(resolve => {
      const approval: Approval = { call, agent, resolve: verdict => {
        signal?.removeEventListener("abort", onAbort);
        setApprovalQueue(queue => queue.filter(item => item !== approval));
        resolve(verdict);
      } };
      const onAbort = () => approval.resolve(false);
      signal?.addEventListener("abort", onAbort, { once: true });
      setApprovalQueue(queue => [...queue, approval]);
    });
  }, [approvals]);
  // ask_user calls wait the same way, one at a time.
  const [questionQueue, setQuestionQueue] = useState<Asking[]>([]);
  const askingId = useRef(0);
  useEffect(() => {
    if (!questions) return;
    questions.ask = (items, signal, agent) => new Promise(resolve => {
      const asking: Asking = { id: askingId.current++, questions: items, agent, resolve: answers => {
        signal?.removeEventListener("abort", onAbort);
        setQuestionQueue(queue => queue.filter(item => item !== asking));
        resolve(answers);
      } };
      const onAbort = () => asking.resolve(undefined);
      signal?.addEventListener("abort", onAbort, { once: true });
      setQuestionQueue(queue => [...queue, asking]);
    });
  }, [questions]);

  // Quitting stops every agent first, so their sessions are saved whole.
  const leave = () => {
    if (ending.current) return;
    ending.current = true;
    void Promise.all(sessions.map(item => item.stop())).then(() => {
      for (const item of sessions) item.runtime.closeSession();
      exit();
    });
  };

  // Cancelling hands queued messages back to the input instead of running them.
  const cancel = () => {
    const pending = session.cancel();
    if (pending.length) setRestore(previous => ({ id: previous.id + 1, text: pending.join(" ") }));
  };

  const approval = approvalQueue[0];
  // One popup at a time: approvals first, then questions.
  const asking = approval ? undefined : questionQueue[0];
  const popup = approval !== undefined || asking !== undefined;
  const panelOpen = (showAgents || showStats || showPicker || showSessions) && !popup;
  useInput((key, modifiers) => {
    if (modifiers.ctrl && key === "c") {
      if (session.running) cancel();
      else leave();
    }
    // Esc also closes panels, unselects tools and closes questions; it only cancels outside them.
    // A second Esc is needed when the suggestion list is open: the first one closes it.
    if (modifiers.escape && session.running && !panelOpen && !toolFocused && !asking && !suggesting) cancel();
  });

  // Only on unmount: loading a session changes the list, and that must not stop the other agents.
  const live = useRef(sessions);
  live.current = sessions;
  useEffect(() => () => {
    for (const item of live.current) {
      item.queue = [];
      if (item.running) item.runtime.abort(new Error("TUI closed"));
    }
  }, []);

  // A saved session opens as another live session of that agent; its other sessions keep running.
  const openSession = async (slot: number, path: string) => {
    // A file already open in a live session is switched to instead of opened twice.
    const running = live.current.findIndex(item => item.storagePath === path);
    if (running >= 0) {
      setCurrent(running);
      setShowSessions(false);
      return;
    }
    if (!open) throw new Error("This meri-code can't load sessions");
    const next = await open(slot, path);
    const index = live.current.length;
    setSessions(list => [...list, next]);
    setCurrent(index);
    setShowSessions(false);
  };

  const submit = (message: string) => {
    if (message === "/exit" || message === "/quit") return leave();
    // These open a panel while the turn keeps streaming behind it.
    if (message === "/agents") {
      setShowAgents(true);
      return;
    }
    if (message === "/stats") {
      setShowStats(true);
      return;
    }
    if (message === "/sessions") {
      setShowSessions(true);
      return;
    }
    // "/agent" opens the picker; "/agent <name>" switches straight to that agent.
    if (message === "/agent" || message.startsWith("/agent ")) {
      const wanted = message.slice("/agent".length).trim();
      const tab = tabs.find(item => item.name === wanted);
      const index = tab?.target ?? sessions.findIndex(item => item.label === wanted);
      if (index >= 0) setCurrent(index);
      else setShowPicker(true);
      return;
    }
    session.send(message);
  };

  const status = approval ? "Waiting for approval" : asking ? "Waiting for your answers" : session.status;
  const slots = [...new Set(sessions.map(item => item.slot))].sort((a, b) => a - b);
  const currentTab = slots.indexOf(session.slot);
  const tabs = slots.map(slot => {
    const group = sessions.filter(item => item.slot === slot);
    const target = slot === session.slot ? current : lastViewed[slot] ?? sessions.indexOf(group[0]);
    const viewed = sessions[target];
    const running = group.filter(item => item.running);
    // Keep the clock on the longest running turn, even if its chat is hidden.
    return {
      name: viewed.name, target, model: viewed.settings.model, live: group.map(item => item.storagePath),
      running: running.length > 0, runningCount: running.length,
      startedAt: running.length ? Math.min(...running.map(item => item.startedAt!)) : null,
      lastTurnMs: viewed.lastTurnMs,
    };
  });
  const switchTo = (index: number) => { setCurrent(tabs[index].target); setShowPicker(false); };
  const { settings } = session;
  return <Box flexDirection="column" height={Math.max(8, rows)}>
    {/* A popup hides the panels so its keys don't reach them; they come back after. */}
    {panelOpen && showAgents ? <AgentsPanel current={current} models={models} onModelChange={changeModel} onEffortChange={changeEffort} onMaxTokensChange={changeMaxTokens}
        agents={sessions.map(item => ({ name: item.label, settings: item.settings, systemPrompt: item.runtime.getSystemPrompt(), running: item.running }))}
        onSwitch={index => { setCurrent(index); setShowAgents(false); }} onClose={() => setShowAgents(false)} />
      : panelOpen && showPicker ? <AgentPicker agents={tabs} current={currentTab} onSelect={switchTo} onClose={() => setShowPicker(false)} />
      : panelOpen && showSessions ? <SessionsPanel agents={tabs} dir={sessionsDir(cwd)} current={currentTab} onLoad={(index, path) => openSession(slots[index], path)} onClose={() => setShowSessions(false)} />
      : panelOpen ? <StatsPanel agents={sessions.map(item => ({ name: item.label, stats: item.runtime.getSessionStats(), context: item.runtime.getContextWindow(), settings: item.settings }))} current={current} onClose={() => setShowStats(false)} />
      : <ChatSpace key={session.storagePath} cwd={cwd} exchanges={session.active ? [...session.completed, session.active] : session.completed} waitingId={session.active?.id ?? null} onToolFocus={setToolFocused} paused={popup || suggesting} onScrolledUp={setScrolledUp} jumpToEnd={jumpToEnd} />}
    {approval && <ApprovalPrompt key={approval.call.id} approval={{ ...approval, agent: sessions.length > 1 ? approval.agent : undefined }} />}
    {asking && <QuestionPrompt key={asking.id} questions={asking.questions} agent={sessions.length > 1 ? asking.agent : undefined} onSubmit={asking.resolve} onDismiss={() => asking.resolve(undefined)} />}
    {session.queue.map((message, index) => <Box key={index} paddingX={1} flexShrink={0}><Text color="gray" wrap="truncate-end">Queued ❯ {message}</Text></Box>)}
    <Box paddingX={1} flexShrink={0}><Text color="gray" wrap="truncate-end">{status}</Text></Box>
    <AgentBar agents={tabs} current={currentTab} onSelect={switchTo} />
    <PromptInput restore={restore} onSubmit={submit} focus={!toolFocused && !panelOpen && !popup} onSuggestingChange={setSuggesting} placeholder={session.running ? "Agent is working… Enter queues a message" : `Message ${session.label}…`} onJumpToEnd={scrolledUp ? () => jumpToEnd.current() : undefined} />
    <Box paddingX={1} flexShrink={0} justifyContent="space-between"><Text color="gray">{settings.model} · effort: {settings.generation?.reasoningEffort ?? "default"}</Text><Text color="blue">{contextLabel(session.context)}</Text></Box>
  </Box>;
}
