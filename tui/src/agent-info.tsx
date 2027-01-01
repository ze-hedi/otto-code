import React, { useState } from "react";
import { Box, Text, useInput } from "ink";
import TextInput from "ink-text-input";
import type { AgentSettings } from "../../agent_loop/utils/configs.js";
import { subagentAssembledSystemPrompt } from "../../agent_loop/patterns/subagents.js";
import type { ModelOption } from "./agent-config.js";

type Field = { label: string; value: string; editable?: boolean };
type AgentView = { name: string; description: string; fields: Field[]; systemPrompt: string; subagents: AgentView[]; running?: boolean };
/** A loaded agent as /agents lists it. */
export type LoadedAgent = { name: string; settings: AgentSettings; systemPrompt: string; running: boolean };

// "none" is what the config stores for "no thinking".
const efforts = ["none", "low", "medium", "high", "xhigh"] as const;
const effortLabel = (effort: string) => effort === "none" ? "no thinking" : effort;

const list = (items: string[] | undefined) => items?.length ? items.join(", ") : "none";

function agentView({ name, settings, systemPrompt, running }: LoadedAgent, chatting: boolean): AgentView {
  return {
    name, running, description: chatting ? "The agent you are chatting with" : "Not in the chat; it keeps running in the background",
    systemPrompt: systemPrompt || "(none)",
    fields: [
      { label: "Model", value: settings.model, editable: true },
      { label: "Effort", value: effortLabel(settings.generation?.reasoningEffort ?? "default"), editable: true },
      { label: "Max tokens", value: String(settings.maxTokens ?? "default"), editable: true },
      { label: "Context window", value: String(settings.contextWindow ?? "default") },
      { label: "Tools", value: list(settings.tools?.map(tool => tool.name)) },
      { label: "Skills", value: list(settings.skills) },
    ],
    subagents: (settings.subagents ?? []).map((subagent): AgentView => ({
      name: subagent.name, description: subagent.description, systemPrompt: subagentAssembledSystemPrompt(subagent), subagents: [],
      fields: [
        { label: "Model", value: subagent.model, editable: true },
        { label: "Effort", value: effortLabel(subagent.reasoningEffort ?? "default"), editable: true },
        { label: "Max tokens", value: String(subagent.maxTokens ?? "default"), editable: true },
        { label: "Playground", value: subagent.playground },
        { label: "Tools", value: list([...subagent.builtInTools ?? [], ...subagent.tools?.map(tool => tool.name) ?? []]) },
        { label: "Skills", value: list(subagent.skills) },
        { label: "Guidelines", value: subagent.guidelines?.join(" ") || "none" },
      ],
    })),
  };
}

// /agents browser; it lives only in the TUI and never reaches the model.
// The top level lists loaded agents; subagents are nested inside their agent.
// Enter on a Model row opens a picker; onModelChange saves the choice to that agent's config.
// Enter on a Max tokens row opens a numeric input; 0 or empty drops the limit.
// Tab on the top level, or Enter on an agent's "Chat with this agent" row, puts that agent in the chat.
export function AgentsPanel({ agents: loaded, current, models, onModelChange, onEffortChange, onMaxTokensChange, onSwitch, onClose }: {
  agents: LoadedAgent[];
  current: number;
  models: ModelOption[];
  onModelChange: (agent: number, model: string, subagent?: number) => string | undefined;
  onEffortChange: (agent: number, effort: string, subagent?: number) => string | undefined;
  onMaxTokensChange: (agent: number, maxTokens: number, subagent?: number) => string | undefined;
  onSwitch: (agent: number) => void;
  onClose: () => void;
}) {
  const agents = loaded.map((agent, index) => agentView(agent, index === current));
  // Open picker: which field it edits and the highlighted option.
  const [picker, setPicker] = useState<{ field: "model" | "effort"; index: number } | null>(null);
  // Open max tokens input; the value is the typed digits.
  const [input, setInput] = useState<{ field: "maxTokens"; value: string } | null>(null);
  const options = picker?.field === "effort" ? efforts.map(effort => effortLabel(effort)) : models.map(option => `${option.provider}/${option.name}`);
  const [message, setMessage] = useState<string | null>(null);
  // Each entry is the selected index at that depth: [agent] then [agent, subagent].
  const [path, setPath] = useState<number[]>([]);
  const [cursor, setCursor] = useState(0);
  const open = path.reduce<AgentView | null>((view, index) => view ? view.subagents[index] : agents[index], null);
  // Detail rows: a loaded agent's switch row, fields, one row per subagent, then the system prompt.
  const switchRows = path.length === 1 ? 1 : 0;
  const rows = open ? switchRows + open.fields.length + open.subagents.length + 1 : agents.length;
  const field = cursor - switchRows;
  const firstSubagentRow = open ? switchRows + open.fields.length : 0;
  const promptRow = open ? firstSubagentRow + open.subagents.length : 0;

  useInput((_, key) => {
    // The TextInput owns the keys while it is open; only Esc comes back here.
    if (input !== null) {
      if (key.escape) setInput(null);
      return;
    }
    if (picker !== null) {
      const count = options.length;
      if (key.upArrow) setPicker({ ...picker, index: (picker.index - 1 + count) % count });
      else if (key.downArrow) setPicker({ ...picker, index: (picker.index + 1) % count });
      else if (key.escape || key.leftArrow) setPicker(null);
      else if (key.return) {
        const subagent = path.length > 1 ? path[1] : undefined;
        const error = picker.field === "effort" ? onEffortChange(path[0], efforts[picker.index], subagent)
          : onModelChange(path[0], options[picker.index], subagent);
        setMessage(error ?? "Saved to agent config · applies on next start");
        setPicker(null);
      }
      return;
    }
    setMessage(null);
    if (key.upArrow) setCursor(previous => (previous - 1 + rows) % rows);
    else if (key.downArrow) setCursor(previous => (previous + 1) % rows);
    else if (key.tab && !open) onSwitch(cursor);
    else if (key.return) {
      if (!open) { setPath([cursor]); setCursor(0); }
      else if (switchRows && cursor === 0) onSwitch(path[0]);
      else if (field === 0 && models.length) {
        const selected = models.findIndex(option => `${option.provider}/${option.name}` === open.fields[0].value);
        setPicker({ field: "model", index: Math.max(0, selected) });
      }
      else if (field === 1) {
        const selected = efforts.findIndex(effort => effortLabel(effort) === open.fields[1].value);
        setPicker({ field: "effort", index: selected >= 0 ? selected : efforts.indexOf("medium") });
      }
      else if (field === 2) {
        const value = open.fields[2].value;
        setInput({ field: "maxTokens", value: value === "default" ? "" : value });
        setMessage(null);
      }
      else if (cursor >= firstSubagentRow && cursor < promptRow) { setPath([...path, cursor - firstSubagentRow]); setCursor(0); }
    } else if (key.escape || key.leftArrow) {
      if (!path.length) return onClose();
      const parent = path.slice(0, -1);
      // Back on an agent, the cursor lands on the subagent row, past the switch row.
      setCursor(parent.length ? 1 + agents[parent[0]].fields.length + path[path.length - 1] : path[0]);
      setPath(parent);
    }
  });

  const pointer = (index: number) => index === cursor ? <Text color="cyan">❯ </Text> : <Text>  </Text>;
  // The rows keep their height: a long system prompt only gets the space left and is cut, instead of squeezing the rows to nothing.
  const frame = (children: React.ReactNode, help: string, prompt?: string) => <Box flexDirection="column" flexGrow={1} flexShrink={1} minHeight={1} overflow="hidden" borderStyle="single" borderColor="gray" paddingX={1}>
    <Box flexDirection="column" flexShrink={0}>{children}</Box>
    {prompt !== undefined && <Box paddingLeft={2} flexShrink={1} minHeight={0} overflow="hidden"><Text>{prompt}</Text></Box>}
    <Box flexGrow={1} />
    <Box flexShrink={0}><Text color="gray">{help}</Text></Box>
  </Box>;

  // Enter in the max tokens input saves it; empty or 0 clears the limit so the provider default applies.
  const submitMaxTokens = (value: string) => {
    const error = onMaxTokensChange(path[0], value ? Number(value) : 0, path.length > 1 ? path[1] : undefined);
    setMessage(error ?? "Saved to agent config · applies on next start");
    setInput(null);
  };

  if (!open) return frame(<>
    <Text bold>Agents</Text>
    <Text> </Text>
    {agents.map((agent, index) => <Text key={agent.name}>
      {pointer(index)}<Text bold color={index === cursor ? "cyan" : undefined}>{agent.name}</Text>
      {agent.running ? <Text color="magenta"> ● running</Text> : <Text color="gray"> ○ idle</Text>}
      <Text color="gray"> · {agent.fields[0].value} · {agent.subagents.length} subagents{index === current ? " · in chat" : ""}</Text>
    </Text>)}
  </>, "↑↓ navigate · Enter open · Tab chat with it · Esc close");

  const breadcrumb = path.map((_, depth) => path.slice(0, depth + 1)
    .reduce<AgentView | null>((view, index) => view ? view.subagents[index] : agents[index], null)!.name);
  if (picker !== null) return frame(<>
    <Text><Text color="gray">Agents › {breadcrumb.join(" › ")} › </Text><Text bold>{picker.field === "effort" ? "Effort" : "Model"}</Text></Text>
    <Text> </Text>
    {options.map((option, index) => <Text key={option}>
      {index === picker.index ? <Text color="cyan">❯ </Text> : <Text>  </Text>}
      {picker.field === "model" && <Text color="gray">{models[index].provider.padEnd(12)}</Text>}
      <Text bold={index === picker.index} color={index === picker.index ? "cyan" : undefined}>{picker.field === "model" ? models[index].name : option}</Text>
      {option === open.fields[picker.field === "effort" ? 1 : 0].value && <Text color="green"> ✓</Text>}
    </Text>)}
  </>, "↑↓ choose · Enter save · Esc cancel");

  if (input !== null) return frame(<>
    <Text><Text color="gray">Agents › {breadcrumb.join(" › ")} › </Text><Text bold>Max tokens</Text></Text>
    <Text> </Text>
    <Box paddingLeft={2}>
      <Text color="cyan">❯ </Text>
      <TextInput value={input.value} onChange={value => setInput({ field: "maxTokens", value: value.replace(/\D/g, "").slice(0, 9) })}
        onSubmit={submitMaxTokens} focus placeholder="default / 0" />
    </Box>
    <Text> </Text>
    <Text color="gray">Output token limit · 0 or empty ignores it and the provider default applies</Text>
  </>, "Type a number · Enter save · Esc cancel");

  const width = Math.max(...open.fields.map(field => field.label.length));
  return frame(<>
    <Text><Text color="gray">Agents › </Text><Text bold>{breadcrumb.join(" › ")}</Text>{open.running && <Text color="magenta"> ● running</Text>}</Text>
    <Text color="gray">{open.description}</Text>
    {message ? <Text color={message.startsWith("Saved") ? "green" : "red"}>{message}</Text> : <Text> </Text>}
    {switchRows > 0 && <><Text>{pointer(0)}{path[0] === current
        ? <Text color="green">✓ In chat</Text>
        : <Text bold color={cursor === 0 ? "cyan" : "green"}>▶ Chat with this agent</Text>}
      <Text color="gray" dimColor>  {path[0] === current ? "(this agent is in the chat)" : "(Enter to switch · others keep running)"}</Text></Text>
      <Text> </Text></>}
    {open.fields.map((field, index) => <Text wrap="truncate-end" key={field.label}>
      {pointer(switchRows + index)}<Text color={switchRows + index === cursor ? "cyan" : "gray"}>{field.label.padEnd(width)}  </Text>
      <Text>{field.value}</Text>{field.editable && <Text color="gray" dimColor>  (Enter to change)</Text>}
    </Text>)}
    {open.subagents.length > 0 && <>
      <Text> </Text>
      <Text bold>Subagents</Text>
      {open.subagents.map((subagent, index) => <Text wrap="truncate-end" key={subagent.name}>
        {pointer(firstSubagentRow + index)}<Text bold color={firstSubagentRow + index === cursor ? "cyan" : undefined}>{subagent.name}</Text>
        <Text color="gray"> · {subagent.fields[0].value} · {subagent.description}</Text>
      </Text>)}
    </>}
    <Text> </Text>
    <Text>{pointer(promptRow)}<Text color={cursor === promptRow ? "cyan" : "gray"}>System prompt</Text></Text>
  </>, open.subagents.length ? "↑↓ navigate · Enter open subagent · Esc back" : "↑↓ navigate · Esc back", open.systemPrompt);
}
