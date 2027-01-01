import React, { useState } from "react";
import { Box, Text, useInput, useWindowSize } from "ink";
import { listSessions, type SavedSession } from "./session.js";

/** 2027-01-01 14:05, in local time. */
export function formatWhen(date: Date): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`;
}

/** live: the session files that agent has open in running sessions; those show as in chat. */
export type SessionAgent = { name: string; live: string[] };

const count = (n: number) => `${n} session${n === 1 ? "" : "s"}`;

/**
 * /sessions: pick an agent, then one of its saved sessions; Enter opens it as another session of
 * that agent, alongside the ones already running. With a single agent it opens on its sessions.
 */
export function SessionsPanel({ agents, dir, current, onLoad, onClose }: {
  agents: SessionAgent[];
  dir: string;
  current: number;
  /** Rejects with the reason the session can't be loaded; the panel shows it. agent: the slot it belongs to. */
  onLoad: (agent: number, path: string) => Promise<void>;
  onClose: () => void;
}) {
  const single = agents.length === 1;
  const [agent, setAgent] = useState<number | undefined>(single ? 0 : undefined);
  const [cursor, setCursor] = useState(single ? 0 : current);
  const [saved] = useState(() => agents.map(item => listSessions(dir, item.name)));
  const [status, setStatus] = useState<{ text: string; error: boolean }>();
  const { rows } = useWindowSize();
  const length = agent === undefined ? agents.length : saved[agent].length;
  const loading = status && !status.error;

  const open = (index: number) => {
    setAgent(index);
    setCursor(0);
    setStatus(undefined);
  };
  const load = (index: number, session: SavedSession) => {
    setStatus({ text: `Opening ${agents[index].name}'s session…`, error: false });
    onLoad(index, session.path).catch(error => setStatus({ text: error instanceof Error ? error.message : String(error), error: true }));
  };
  useInput((input, key) => {
    if (loading) return;
    if (key.escape) return onClose();
    if (key.upArrow) return setCursor(previous => Math.max(0, previous - 1));
    if (key.downArrow) return setCursor(previous => Math.min(length - 1, previous + 1));
    if (agent === undefined) {
      if (key.return) open(cursor);
      else if (/^[1-9]$/.test(input) && Number(input) <= agents.length) open(Number(input) - 1);
      return;
    }
    if ((key.leftArrow || key.backspace || key.delete) && !single) {
      setCursor(agent);
      setAgent(undefined);
      setStatus(undefined);
    } else if (key.return && saved[agent][cursor]) load(agent, saved[agent][cursor]);
  });

  // The rows left once the panel's frame, the status line, the agent bar and the input are drawn.
  const size = Math.max(3, rows - 14);
  const start = Math.max(0, Math.min(cursor - Math.floor(size / 2), length - size));
  const pointer = (index: number) => index === cursor ? <Text color="cyan">❯ </Text> : <Text>  </Text>;
  const width = Math.max(...agents.map(item => item.name.length));
  const hint = agent === undefined ? "↑↓ choose · Enter or 1-9 open · Esc close"
    : `↑↓ choose · Enter load session${single ? "" : " · ← agents"} · Esc close`;
  return <Box flexDirection="column" flexGrow={1} flexShrink={1} minHeight={1} overflow="hidden" borderStyle="single" borderColor="gray" paddingX={1}>
    <Text bold>Sessions{agent !== undefined && <Text color="cyan"> › {agents[agent].name}</Text>}{agent !== undefined && length > size && <Text color="gray"> ({cursor + 1}/{length})</Text>}</Text>
    <Text> </Text>
    {agent === undefined
      ? agents.map((item, index) => <Text key={item.name} wrap="truncate-end">
        {pointer(index)}<Text color="gray">{index + 1} </Text>
        <Text bold color={index === cursor ? "cyan" : undefined}>{item.name.padEnd(width)}</Text>
        <Text color="gray">  {saved[index].length ? `${count(saved[index].length)} · last edited ${formatWhen(saved[index][0].modified)}` : "no saved sessions"}</Text>
      </Text>)
      : length === 0 ? <Text color="gray">No saved sessions for {agents[agent].name} yet.</Text>
      : saved[agent].slice(start, start + size).map((session, offset) => {
        const index = start + offset;
        return <Text key={session.path} wrap="truncate-end">
          {pointer(index)}<Text color={index === cursor ? "cyan" : "gray"}>{formatWhen(session.modified)}</Text>
          {agents[agent].live.includes(session.path) && <Text color="green"> ● in chat</Text>}
          <Text bold={index === cursor}>  {session.prompt.replace(/\s+/g, " ").trim()}</Text>
        </Text>;
      })}
    <Box flexGrow={1} />
    {status && <Text color={status.error ? "red" : "yellow"} wrap="wrap">{status.text}</Text>}
    <Text color="gray">{hint}</Text>
  </Box>;
}
