import React, { useEffect, useRef, useState } from "react";
import { Box, Text, measureElement, useInput, type DOMElement } from "ink";

export type AgentTab = { name: string; running: boolean; model: string };

const spinner = ["◐", "◓", "◑", "◒"];

/** Turns while any agent runs, so a busy tab visibly moves. */
function useSpinner(active: boolean): string {
  const [frame, setFrame] = useState(0);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setFrame(previous => (previous + 1) % spinner.length), 150);
    return () => clearInterval(timer);
  }, [active]);
  return spinner[frame];
}

function badge(agent: AgentTab, spin: string) {
  return agent.running ? <Text color="magenta">{spin}</Text> : <Text color="gray">○</Text>;
}

/**
 * The agents as tabs above the input: the one in the chat is highlighted, running ones spin.
 * Clicking a tab switches to it; the chat's SGR mouse mode delivers the clicks.
 */
export function AgentBar({ agents, current, onSelect }: { agents: AgentTab[]; current: number; onSelect: (index: number) => void }) {
  const spin = useSpinner(agents.some(agent => agent.running));
  const tabs = useRef<(DOMElement | null)[]>([]);
  const select = useRef(onSelect);
  select.current = onSelect;
  useEffect(() => {
    const onData = (chunk: Buffer | string) => {
      for (const match of chunk.toString().matchAll(/\x1b\[<0;(\d+);(\d+)M/g)) {
        const [column, row] = [Number(match[1]) - 1, Number(match[2]) - 1];
        const index = tabs.current.findIndex(node => {
          if (!node) return false;
          const box = measureElement(node);
          return row >= box.y && row < box.y + box.height && column >= box.x && column < box.x + box.width;
        });
        if (index >= 0) select.current(index);
      }
    };
    process.stdin.on("data", onData);
    return () => { process.stdin.off("data", onData); };
  }, []);
  return <Box paddingX={1} flexShrink={0} justifyContent="space-between">
    <Box flexShrink={1} overflow="hidden">
      <Text color="gray">Agent </Text>
      {agents.map((agent, index) => <Box key={agent.name} ref={node => { tabs.current[index] = node; }} marginRight={1} flexShrink={0}>
        {index === current
          ? <Text backgroundColor="#1f3a5f" color="white" bold> {badge(agent, spin)} {agent.name} </Text>
          : <Text color="gray"> {badge(agent, spin)} {agent.name} </Text>}
      </Box>)}
    </Box>
    {agents.length > 1 && <Text color="gray" wrap="truncate">click a tab or /agent to switch</Text>}
  </Box>;
}

/** /agent: pick the agent to chat with. Number keys jump straight to one. */
export function AgentPicker({ agents, current, onSelect, onClose }: { agents: AgentTab[]; current: number; onSelect: (index: number) => void; onClose: () => void }) {
  const [cursor, setCursor] = useState(current);
  const spin = useSpinner(agents.some(agent => agent.running));
  useInput((input, key) => {
    if (key.upArrow) setCursor(previous => (previous - 1 + agents.length) % agents.length);
    else if (key.downArrow) setCursor(previous => (previous + 1) % agents.length);
    else if (key.return) onSelect(cursor);
    else if (key.escape) onClose();
    else if (/^[1-9]$/.test(input) && Number(input) <= agents.length) onSelect(Number(input) - 1);
  });
  const width = Math.max(...agents.map(agent => agent.name.length));
  return <Box flexDirection="column" flexGrow={1} flexShrink={1} minHeight={1} overflow="hidden" borderStyle="single" borderColor="gray" paddingX={1}>
    <Text bold>Switch agent</Text>
    <Text> </Text>
    {agents.map((agent, index) => <Text key={agent.name} wrap="truncate-end">
      {index === cursor ? <Text color="cyan">❯ </Text> : <Text>  </Text>}
      <Text color="gray">{index + 1} </Text>
      {badge(agent, spin)} <Text bold color={index === cursor ? "cyan" : undefined}>{agent.name.padEnd(width)}</Text>
      <Text color="gray">  {agent.running ? "running" : "idle   "} · {agent.model}{index === current ? " · in chat" : ""}</Text>
    </Text>)}
    <Box flexGrow={1} />
    <Text color="gray">↑↓ choose · Enter or 1-9 switch · Esc close</Text>
  </Box>;
}
