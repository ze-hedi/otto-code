/** A slash command: offered in the input dropdown and dispatched by `App`. */
export type Command = {
  name: string;        // without the leading slash
  args?: string;       // argument hint, e.g. "<name>"; its presence means completion appends a trailing space
  aliases?: string[];
  description: string;
};

// Registry order is the display order AND the order of the hint line; keep it identical to today's hint.
export const COMMANDS: Command[] = [
  { name: "agent", args: "<name>", description: "Switch to another agent" },
  { name: "agents", description: "Open the agent panel: model, effort, max tokens, prompt" },
  { name: "sessions", description: "Open a saved session" },
  { name: "stats", description: "Show tokens, tool calls and subagent totals" },
  { name: "compact", args: "[instructions]", description: "Compact the conversation now" },
  { name: "exit", aliases: ["quit"], description: "Exit (also /quit)" },
];

export type Suggestion = { open: boolean; query: string; matches: Command[]; highlight: number };

/** Commands whose name or one of whose aliases starts with the query, in registry order. */
function match(query: string): Command[] {
  const lower = query.toLowerCase();
  return COMMANDS.filter(command => command.name.toLowerCase().startsWith(lower)
    || (command.aliases ?? []).some(alias => alias.toLowerCase().startsWith(lower)));
}

/**
 * The dropdown state for what is typed so far. Open only for a slash command name with no
 * whitespace yet that matches something; `dismissed` keeps it shut until the text changes again.
 */
export function suggestCommands(input: string, highlight: number, dismissed: boolean): Suggestion {
  const query = input.slice(1);
  const closed: Suggestion = { open: false, query, matches: [], highlight: 0 };
  if (dismissed || !input.startsWith("/") || /\s/.test(query)) return closed;
  const matches = match(query);
  if (!matches.length) return closed;
  return { open: true, query, matches, highlight: Math.max(0, Math.min(highlight, matches.length - 1)) };
}

/**
 * Where the highlight lands when the text changes: the command named or aliased exactly, else
 * the first match. Typing "/agent" picks agent, not agents.
 */
export function startingHighlight(input: string): number {
  const query = input.slice(1).toLowerCase();
  const index = match(input.slice(1)).findIndex(command => command.name.toLowerCase() === query
    || (command.aliases ?? []).some(alias => alias.toLowerCase() === query));
  return Math.max(0, index);
}

/** Arrow keys: clamp into range, then wrap around both ways. */
export function moveHighlight(highlight: number, delta: number, length: number): number {
  if (length <= 0) return 0;
  const current = Math.max(0, Math.min(highlight, length - 1));
  return (((current + delta) % length) + length) % length;
}

/** The text Tab inserts; the trailing space only appears for a command that takes an argument. */
export function completeCommand(command: Command): string {
  return `/${command.name}${command.args ? " " : ""}`;
}

/** The hint line's command list, so it can never drift from the registry. */
export function commandHint(): string {
  return COMMANDS.map(command => `/${command.name}`).join(" · ");
}
