import React, { useEffect, useRef, useState } from "react";
import { Box, Text, measureElement, useApp, useBoxMetrics, useInput, useWindowSize, type DOMElement } from "ink";
import TextInput from "ink-text-input";
import type { AgentRuntime } from "../../agent_loop/utils/runtime.js";
import { applyEvent, type Block, type Exchange } from "./session.js";
import { Markdown } from "./markdown.js";

type ToolBlock = Extract<Block, { kind: "tool" }>;

function toolSummary(block: ToolBlock): string {
  const args = block.args && typeof block.args === "object" ? block.args as Record<string, unknown> : {};
  const detail = args.path ?? args.command ?? "";
  const line = String(detail).split("\n")[0];
  return line.length > 72 ? `${line.slice(0, 72)}…` : line;
}

function ToolBox({ block, expanded, selected, register }: {
  block: ToolBlock;
  expanded: boolean;
  selected: boolean;
  register: (node: DOMElement | null) => void;
}) {
  const color = block.status === "error" ? "red" : block.status === "done" ? "green" : "magenta";
  return <Box ref={register} flexDirection="column" borderStyle="round" borderColor={selected ? "cyan" : color} paddingX={1} marginBottom={1}>
    <Text color={color}>{expanded ? "▾" : "▸"} {block.name} <Text color="gray">{toolSummary(block)}</Text> <Text dimColor>{block.status}</Text></Text>
    {expanded && <Box flexDirection="column" paddingLeft={2}>
      <Text color="gray">Arguments</Text>
      <Text>{JSON.stringify(block.args, null, 2) ?? String(block.args)}</Text>
      {block.output !== undefined && <><Text color="gray">Output</Text><Text color={block.status === "error" ? "red" : undefined}>{block.output || "(empty)"}</Text></>}
    </Box>}
  </Box>;
}

function ResultBlock({ block }: { block: Exclude<Block, ToolBlock> }) {
  if (block.kind === "text") return <Markdown>{block.text}</Markdown>;
  if (block.kind === "thinking") return <Box flexDirection="column"><Text color="yellow" dimColor>Thinking</Text><Text color="gray">{block.text}</Text></Box>;
  return <Text color="yellow">{block.text}</Text>;
}

function Transcript({ exchange, expanded, selected, register }: {
  exchange: Exchange;
  expanded: Set<string>;
  selected: string | null;
  register: (key: string, node: DOMElement | null) => void;
}) {
  return <Box flexDirection="column" marginBottom={1}>
    <Text color="green" bold>❯ {exchange.prompt}</Text>
    {exchange.blocks.map((block, index) => {
      if (block.kind !== "tool") return <ResultBlock key={index} block={block} />;
      const key = `${exchange.id}:${block.id}`;
      return <ToolBox key={key} block={block} expanded={expanded.has(key)} selected={selected === key} register={node => register(key, node)} />;
    })}
  </Box>;
}

function ChatSpace({ exchanges, onToolFocus }: { exchanges: Exchange[]; onToolFocus: (focused: boolean) => void }) {
  const viewportRef = useRef(null);
  const contentRef = useRef(null);
  const toolRefs = useRef(new Map<string, DOMElement>());
  const viewport = useBoxMetrics(viewportRef);
  const content = useBoxMetrics(contentRef);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [selected, setSelected] = useState<string | null>(null);
  const toolKeys = exchanges.flatMap(exchange => exchange.blocks.filter((block): block is ToolBlock => block.kind === "tool")
    .map(block => `${exchange.id}:${block.id}`));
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
  const maxScroll = Math.max(0, content.height - viewport.clientHeight);
  const scrollTop = requestedTop === null ? maxScroll : Math.min(requestedTop, maxScroll);

  const move = (delta: number) => {
    setRequestedTop(previous => {
      const current = previous === null ? maxScroll : Math.min(previous, maxScroll);
      const next = Math.max(0, Math.min(maxScroll, current + delta));
      return next >= maxScroll ? null : next;
    });
  };
  const moveRef = useRef(move);
  moveRef.current = move;

  useInput((_, key) => {
    if (key.pageUp) move(-Math.max(1, viewport.clientHeight - 2));
    else if (key.pageDown) move(Math.max(1, viewport.clientHeight - 2));
    else if (key.upArrow) move(-3);
    else if (key.downArrow) move(3);
    else if (key.home && key.ctrl) setRequestedTop(0);
    else if (key.end && key.ctrl) setRequestedTop(null);
    else if (key.tab && toolKeys.length) {
      const index = selected === null ? -1 : toolKeys.indexOf(selected);
      const next = key.shift ? (index <= 0 ? null : toolKeys[index - 1]) : (index + 1 >= toolKeys.length ? null : toolKeys[index + 1]);
      select(next);
    } else if (key.return && selected) toggle(selected);
    else if (key.escape && selected) select(null);
  });

  const clickRef = useRef((_x: number, _y: number) => {});
  clickRef.current = (x, y) => {
    const viewportNode = viewportRef.current;
    if (!viewportNode) return;
    const area = measureElement(viewportNode);
    const row = y - 1;
    const column = x - 1;
    if (row < area.y || row >= area.y + area.height) return;
    for (const [key, node] of toolRefs.current) {
      const box = measureElement(node);
      const top = box.y - scrollTop;
      if (row >= top && row < top + box.height && column >= box.x && column < box.x + box.width) {
        toggle(key);
        return;
      }
    }
  };

  useEffect(() => {
    // SGR mouse mode reports wheel events without stealing keyboard focus.
    let pending = "";
    const onData = (chunk: Buffer | string) => {
      const input = (pending + chunk.toString()).slice(-256);
      const pattern = /\x1b\[<(\d+);(\d+);(\d+)([mM])/g;
      for (const match of input.matchAll(pattern)) {
        const button = Number(match[1]);
        if (button === 64 || button === 65) moveRef.current(button === 64 ? -3 : 3);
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
      {exchanges.length === 0
        ? <Text color="gray">Start a conversation. The agent can read, write, edit, and run bash in this directory.</Text>
        : exchanges.map(exchange => <Transcript key={exchange.id} exchange={exchange} expanded={expanded} selected={selected}
            register={(key, node) => { if (node) toolRefs.current.set(key, node); else toolRefs.current.delete(key); }} />)}
    </Box>
  </Box>;
}

export function App({ runtime, cwd, model }: { runtime: AgentRuntime; cwd: string; model: string }) {
  const { exit } = useApp();
  const { rows } = useWindowSize();
  const [input, setInput] = useState("");
  const [completed, setCompleted] = useState<Exchange[]>([]);
  const [active, setActive] = useState<Exchange | null>(null);
  const [status, setStatus] = useState("Ready");
  const [toolFocused, setToolFocused] = useState(false);
  const busy = useRef(false);
  const activeRef = useRef<Exchange | null>(null);
  const nextId = useRef(0);
  const ending = useRef(false);

  const leave = () => {
    if (ending.current) return;
    ending.current = true;
    runtime.closeSession();
    exit();
  };

  useInput((key, modifiers) => {
    if (modifiers.ctrl && key === "c") {
      if (busy.current) {
        setStatus("Cancelling…");
        runtime.abort(new Error("Cancelled"));
      } else leave();
    }
    if (key === "escape" && busy.current) {
      setStatus("Cancelling…");
      runtime.abort(new Error("Cancelled"));
    }
  });

  useEffect(() => () => {
    if (busy.current) runtime.abort(new Error("TUI closed"));
  }, [runtime]);

  const submit = (value: string) => {
    const message = value.trim();
    if (!message || busy.current) return;
    setInput("");
    if (message === "/exit" || message === "/quit") return leave();
    busy.current = true;
    const exchange: Exchange = { id: ++nextId.current, prompt: message, blocks: [] };
    activeRef.current = exchange;
    setActive(exchange);
    setStatus("Thinking…");
    void (async () => {
      try {
        await runtime.chat(message, event => {
          if (event.type === "tool_execution_start") setStatus(`Running ${event.call.name}…`);
          if (event.type === "thinking") setStatus("Thinking…");
          if (event.type === "text") setStatus("Responding…");
          const current = activeRef.current;
          if (current) {
            activeRef.current = applyEvent(current, event);
            setActive(activeRef.current);
          }
        });
      } catch (error) {
        const current = activeRef.current;
        if (current) {
          activeRef.current = { ...current, blocks: [...current.blocks, { kind: "notice", text: error instanceof Error ? error.message : String(error) }] };
          setActive(activeRef.current);
        }
      } finally {
        const finished = activeRef.current;
        if (finished) setCompleted(previous => [...previous, finished]);
        activeRef.current = null;
        setActive(null);
        busy.current = false;
        setStatus("Ready");
      }
    })();
  };

  return <Box flexDirection="column" height={Math.max(8, rows)}>
    <Box borderStyle="single" borderColor="cyan" paddingX={1} flexShrink={0}>
      <Text bold color="cyan">otto </Text><Text color="gray"> {model} · {cwd}</Text>
    </Box>
    <ChatSpace exchanges={active ? [...completed, active] : completed} onToolFocus={setToolFocused} />
    <Box paddingX={1} flexShrink={0}><Text color="gray">{status} · Click tool / Tab+Enter · ↑↓ scroll · Esc cancel · /exit quit</Text></Box>
    <Box borderStyle="round" borderColor="green" paddingX={1} flexShrink={0}>
      <Text color="green">❯ </Text><TextInput value={input} onChange={setInput} onSubmit={submit} focus={!busy.current && !toolFocused} placeholder={busy.current ? "Agent is working…" : "Message Otto…"} />
    </Box>
  </Box>;
}
