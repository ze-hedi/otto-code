import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";

export interface Skill {
  name: string;
  description: string;
  path: string;
}

/** Load the metadata needed to advertise skills; bodies stay on disk until read by a tool. */
export function loadSkills(folders: string[] = []): Skill[] {
  const skills: Skill[] = [];
  const names = new Set<string>();
  for (const folder of folders) {
    const path = resolve(folder, "SKILL.md");
    let source: string;
    try {
      if (!statSync(resolve(folder)).isDirectory()) throw new Error("not a directory");
      source = readFileSync(path, "utf8");
    } catch (error) {
      throw new Error(`Cannot load skill from ${resolve(folder)}: ${error instanceof Error ? error.message : String(error)}`);
    }
    const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(source);
    if (!frontmatter) throw new Error(`Invalid skill ${path}: missing YAML frontmatter`);
    const fields = new Map<string, string>();
    for (const line of frontmatter[1].split(/\r?\n/)) {
      if (!line.trim() || line.trimStart().startsWith("#")) continue;
      const field = /^([a-zA-Z][\w-]*):\s*(.*?)\s*$/.exec(line);
      if (!field) throw new Error(`Invalid skill ${path}: unsupported frontmatter line ${JSON.stringify(line)}`);
      let value = field[2];
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
      fields.set(field[1], value.trim());
    }
    const name = fields.get("name");
    const description = fields.get("description");
    if (!name || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) throw new Error(`Invalid skill ${path}: name must be kebab-case`);
    if (!description) throw new Error(`Invalid skill ${path}: description is required`);
    if (names.has(name)) throw new Error(`Duplicate skill name: ${name}`);
    names.add(name);
    skills.push({ name, description, path });
  }
  return skills;
}

export function skillSystemPrompt(prompt: string, skills: Skill[]): string {
  if (!skills.length) return prompt;
  const entries = skills.map(skill => `- ${skill.name}: ${skill.description}\n  Instructions: ${skill.path}`);
  return [prompt, `## Available skills ##\nWhen a task matches a skill description, read its SKILL.md before using it. Resolve referenced files relative to the skill folder.\n${entries.join("\n")}`]
    .filter(Boolean).join("\n\n");
}
