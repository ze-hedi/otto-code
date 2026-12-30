import React, { useState } from "react";
import { Box, Text, useInput } from "ink";
import type { AgentSettings } from "../../agent_loop/utils/configs.js";
import { subagentAssembledSystemPrompt } from "../../agent_loop/patterns/subagents.js";
import type { ModelOption } from "./agent-config.js";

type Field = { label: string; value: string; editable?: boolean };
type AgentView = { name: string; description: string; fields: Field[]; systemPrompt: string; subagents: AgentView[] };

const list = (items: string[] | undefined) => items?.length ? items.join(", ") : "none";

function agentView(settings: AgentSettings, systemPrompt: string): AgentView {
  return {
    name: "main", description: "The agent you are chatting with",
    systemPrompt: systemPrompt || "(none)",
    fields: [
      { label: "Model", value: settings.model, editable: true },
      { label: "Effort", value: settings.generation?.reasoningEffort ?? "default", editable: true },
      { label: "Max tokens", value: String(settings.maxTokens ?? "default") },
      { label: "Context window", value: String(settings.contextWindow ?? "default") },
      { label: "Tools", value: list(settings.tools?.map(tool => tool.name)) },
      { label: "Skills", value: list(settings.skills) },
    ],
    subagents: (settings.subagents ?? []).map((subagent): AgentView => ({
      name: subagent.name, description: subagent.description, systemPrompt: subagentAssembledSystemPrompt(subagent), subagents: [],
      fields: [
        { label: "Model", value: subagent.model, editable: true },
        { label: "Effort", value: subagent.reasoningEffort ?? "default", editable: true },
        { label: "Max tokens", value: String(subagent.maxTokens ?? "default") },
        { label: "Playground", value: subagent.playground },
        { label: "Tools", value: list([...subagent.builtInTools ?? [], ...subagent.tools?.map(tool => tool.name) ?? []]) },
        { label: "Skills", value: list(subagent.skills) },
        { label: "Guidelines", value: subagent.guidelines?.join(" ") || "none" },
      ],
    })),
  };
}

// /agents browser; it lives only in the TUI and never reaches the model.
// The top level lists loaded agents (one for now); subagents are nested inside their agent.
// Enter on a Model row opens a picker; onModelChange saves the choice to the agent config.
export function AgentsPanel({ settings, systemPrompt, models, onModelChange, onClose }: {
  settings: AgentSettings;
  systemPrompt: string;
  models: ModelOption[];
  onModelChange: (model: string, subagent?: number) => string | undefined;
  onClose: () => void;
}) {
  const agents = [agentView(settings, systemPrompt)];
  // Index into models while the model picker is open.
  const [picker, setPicker] = useState<number | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  // Each entry is the selected index at that depth: [agent] then [agent, subagent].
  const [path, setPath] = useState<number[]>([]);
  const [cursor, setCursor] = useState(0);
  const open = path.reduce<AgentView | null>((view, index) => view ? view.subagents[index] : agents[index], null);
  // Detail rows: fields, one row per subagent, then the system prompt.
  const rows = open ? open.fields.length + open.subagents.length + 1 : agents.length;
  const firstSubagentRow = open ? open.fields.length : 0;
  const promptRow = open ? firstSubagentRow + open.subagents.length : 0;

  useInput((_, key) => {
    if (picker !== null) {
      if (key.upArrow) setPicker((picker - 1 + models.length) % models.length);
      else if (key.downArrow) setPicker((picker + 1) % models.length);
      else if (key.escape || key.leftArrow) setPicker(null);
      else if (key.return) {
        const choice = models[picker];
        const error = onModelChange(`${choice.provider}/${choice.name}`, path.length > 1 ? path[1] : undefined);
        setMessage(error ?? "Saved to agent config · applies on next start");
        setPicker(null);
      }
      return;
    }
    setMessage(null);
    if (key.upArrow) setCursor(current => (current - 1 + rows) % rows);
    else if (key.downArrow) setCursor(current => (current + 1) % rows);
    else if (key.return) {
      if (!open) { setPath([cursor]); setCursor(0); }
      else if (cursor === 0 && models.length) {
        const current = models.findIndex(option => `${option.provider}/${option.name}` === open.fields[0].value);
        setPicker(Math.max(0, current));
      }
      else if (cursor >= firstSubagentRow && cursor < promptRow) { setPath([...path, cursor - firstSubagentRow]); setCursor(0); }
    } else if (key.escape || key.leftArrow) {
      if (!path.length) return onClose();
      const parent = path.slice(0, -1);
      setCursor(parent.length ? agents[parent[0]].fields.length + path[path.length - 1] : path[0]);
      setPath(parent);
    }
  });

  const pointer = (index: number) => index === cursor ? <Text color="cyan">❯ </Text> : <Text>  </Text>;
  const frame = (children: React.ReactNode, help: string) => <Box flexDirection="column" flexGrow={1} flexShrink={1} minHeight={1} overflow="hidden" borderStyle="single" borderColor="gray" paddingX={1}>
    {children}
    <Box flexGrow={1} />
    <Text color="gray">{help}</Text>
  </Box>;

  if (!open) return frame(<>
    <Text bold>Agents</Text>
    <Text> </Text>
    {agents.map((agent, index) => <Text key={agent.name}>
      {pointer(index)}<Text bold color={index === cursor ? "cyan" : undefined}>{agent.name}</Text>
      <Text color="gray"> · {agent.fields[0].value} · {agent.subagents.length} subagents</Text>
    </Text>)}
  </>, "↑↓ navigate · Enter open · Esc close");

  const breadcrumb = path.map((_, depth) => path.slice(0, depth + 1)
    .reduce<AgentView | null>((view, index) => view ? view.subagents[index] : agents[index], null)!.name);
  if (picker !== null) return frame(<>
    <Text><Text color="gray">Agents › {breadcrumb.join(" › ")} › </Text><Text bold>Model</Text></Text>
    <Text> </Text>
    {models.map((option, index) => <Text key={`${option.provider}/${option.name}`}>
      {index === picker ? <Text color="cyan">❯ </Text> : <Text>  </Text>}
      <Text color="gray">{option.provider.padEnd(12)}</Text>
      <Text bold={index === picker} color={index === picker ? "cyan" : undefined}>{option.name}</Text>
      {`${option.provider}/${option.name}` === open.fields[0].value && <Text color="green"> ✓</Text>}
    </Text>)}
  </>, "↑↓ choose · Enter save · Esc cancel");

  const width = Math.max(...open.fields.map(field => field.label.length));
  return frame(<>
    <Text><Text color="gray">Agents › </Text><Text bold>{breadcrumb.join(" › ")}</Text></Text>
    <Text color="gray">{open.description}</Text>
    {message ? <Text color={message.startsWith("Saved") ? "green" : "red"}>{message}</Text> : <Text> </Text>}
    {open.fields.map((field, index) => <Text key={field.label}>
      {pointer(index)}<Text color={index === cursor ? "cyan" : "gray"}>{field.label.padEnd(width)}  </Text>
      <Text>{field.value}</Text>{index === 0 ? <Text color="gray" dimColor>  (Enter to change)</Text> : field.editable && <Text color="gray" dimColor>  (editable soon)</Text>}
    </Text>)}
    {open.subagents.length > 0 && <>
      <Text> </Text>
      <Text bold>Subagents</Text>
      {open.subagents.map((subagent, index) => <Text key={subagent.name}>
        {pointer(firstSubagentRow + index)}<Text bold color={firstSubagentRow + index === cursor ? "cyan" : undefined}>{subagent.name}</Text>
        <Text color="gray"> · {subagent.fields[0].value} · {subagent.description}</Text>
      </Text>)}
    </>}
    <Text> </Text>
    <Text>{pointer(promptRow)}<Text color={cursor === promptRow ? "cyan" : "gray"}>System prompt</Text></Text>
    <Box paddingLeft={2}><Text>{open.systemPrompt}</Text></Box>
  </>, open.subagents.length ? "↑↓ navigate · Enter open subagent · Esc back" : "↑↓ navigate · Esc back");
}
