export type BashVerdict = "allow" | "ask" | "deny";

const normalize = (text: string) => text.trim().replace(/\s+/g, " ");

/** Splits on &&, ||, ;, |, & and newlines. Quotes are not parsed: a split inside quotes only makes a part ask. */
export function bashParts(command: string): string[] {
  return command.split(/&&|\|\||[;|&\n]/).map(normalize).filter(Boolean);
}

/** Whole-word prefix: "git status" matches "git status -s" but not "git statusx". */
function startsWithWords(part: string, prefix: string): boolean {
  const words = normalize(prefix);
  return part === words || part.startsWith(`${words} `);
}

function containsWords(part: string, entry: string): boolean {
  const words = normalize(entry);
  return ` ${part} `.includes(` ${words} `);
}

/**
 * deny when any part contains a denied command, allow when every part starts with an allowed prefix,
 * ask otherwise. Substitutions and output redirects always ask, since they can hide another command.
 */
export function bashVerdict(command: string, allow: string[], deny: string[]): BashVerdict {
  // Stream merges like 2>&1 neither write files nor start commands.
  const plain = command.replace(/\d?>&\d/g, "");
  const parts = bashParts(plain);
  if (parts.some(part => deny.some(entry => containsWords(part, entry)))) return "deny";
  if (/\$\(|`|>/.test(plain)) return "ask";
  if (parts.length && parts.every(part => allow.some(prefix => startsWithWords(part, prefix)))) return "allow";
  return "ask";
}

const subcommandTools = new Set(["git", "npm", "npx", "pnpm", "yarn", "cargo", "docker", "kubectl", "go", "uv", "pip"]);

/** The prefix "always allow" remembers for a command: one word, or two for tools with subcommands. */
export function bashPrefix(command: string): string | undefined {
  const [first, second] = bashParts(command)[0]?.split(" ") ?? [];
  if (!first) return undefined;
  return subcommandTools.has(first) && second && !second.startsWith("-") ? `${first} ${second}` : first;
}
