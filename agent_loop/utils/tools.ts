import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { Type } from "@sinclair/typebox";
import type { ToolInput } from "../models/model.js";
import type { FileLocks, LockMode } from "./file-locks.js";

const MAX_BYTES = 50 * 1024;
const result = (text: string) => ({ content: [{ type: "text" as const, text }] });
const file = (cwd: string, path: string) => resolve(cwd, path);

function bounded(text: string, maxLines: number, tail = false) {
  const lines = text.split("\n");
  const selected = tail ? lines.slice(-maxLines) : lines.slice(0, maxLines);
  let output = selected.join("\n");
  while (Buffer.byteLength(output) > MAX_BYTES && selected.length) {
    tail ? selected.shift() : selected.pop();
    output = selected.join("\n");
  }
  return { output, omitted: lines.length > selected.length };
}

/** Local coding tools for AgentSettings.tools or Agent.set_tool(). Reads share a path and mutations require exclusive access. */
export function createCodingTools(cwd: string, lock?: { locks: FileLocks; owner: string }): ToolInput[] {
  const withFileLock = async <T>(path: string, mode: LockMode, action: (target: string) => Promise<T>): Promise<T> => {
    const target = file(cwd, path);
    const holder = lock?.locks.claim(target, lock.owner, mode);
    if (holder !== undefined) throw new Error(`${path} is locked by ${holder}. Do not retry. Work on other files or report the conflict.`);
    try {
      return await action(target);
    } finally {
      lock?.locks.release(target, lock.owner, mode);
    }
  };
  const read: ToolInput = {
    name: "read", label: "Read", executionMode: "parallel",
    description: "Read up to 200 lines of a UTF-8 file. Use offset to continue reading.",
    promptSnippet: "read: Read file contents",
    promptGuidelines: ["Use read to examine files instead of cat or sed."],
    parameters: Type.Object({ path: Type.String(), offset: Type.Optional(Type.Integer({ minimum: 1 })), limit: Type.Optional(Type.Integer({ minimum: 1 })) }),
    execute: async (_, input, signal) => {
      const { path, offset = 1, limit = 200 } = input as { path: string; offset?: number; limit?: number };
      if (!Number.isSafeInteger(offset) || offset < 1 || !Number.isSafeInteger(limit) || limit < 1) throw new Error("offset and limit must be positive integers");
      signal?.throwIfAborted();
      return withFileLock(path, "read", async target => {
        const lines = (await readFile(target, { encoding: "utf8", signal })).split("\n");
        if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
        if (offset > lines.length) throw new Error(`Offset ${offset} is beyond end of file (${lines.length} lines)`);
        const selected = lines.slice(offset - 1, offset - 1 + Math.min(limit, 200));
        const { output, omitted } = bounded(selected.join("\n"), 200);
        const shown = output ? output.split("\n").length : 0;
        const next = offset + shown;
        return result(output + (next <= lines.length ? `\n\n[Showing lines ${offset}-${next - 1} of ${lines.length}. Use offset=${next} to continue.]` : omitted ? "\n[Output truncated at 50 KB.]" : ""));
      });
    },
  };
  const write: ToolInput = {
    name: "write", label: "Write", description: "Write UTF-8 content to a file, creating parent directories.",
    promptSnippet: "write: Create or overwrite files",
    promptGuidelines: ["Use write only for new files or complete rewrites."],
    parameters: Type.Object({ path: Type.String(), content: Type.String() }),
    execute: async (_, input, signal) => {
      const { path, content } = input as { path: string; content: string };
      signal?.throwIfAborted();
      return withFileLock(path, "write", async target => {
        await mkdir(dirname(target), { recursive: true });
        signal?.throwIfAborted();
        await writeFile(target, content, "utf8");
        return result(`Wrote ${path}`);
      });
    },
  };
  const edit: ToolInput = {
    name: "edit", label: "Edit", description: "Replace one unique exact text match in a UTF-8 file.",
    promptSnippet: "edit: Make precise file edits with exact text replacement",
    promptGuidelines: ["Use edit for targeted changes.", "oldText must exactly and uniquely match the file. Keep it short; do not include large unchanged regions."],
    parameters: Type.Object({ path: Type.String(), oldText: Type.String(), newText: Type.String() }),
    execute: async (_, input, signal) => {
      const { path, oldText, newText } = input as { path: string; oldText: string; newText: string };
      if (!oldText) throw new Error("oldText must not be empty");
      signal?.throwIfAborted();
      return withFileLock(path, "write", async target => {
        const content = await readFile(target, "utf8");
        const at = content.indexOf(oldText);
        if (at < 0) throw new Error("oldText was not found");
        if (content.indexOf(oldText, at + oldText.length) >= 0) throw new Error("oldText is not unique");
        signal?.throwIfAborted();
        await writeFile(target, content.slice(0, at) + newText + content.slice(at + oldText.length), "utf8");
        return result(`Edited ${path}`);
      });
    },
  };
  const bash: ToolInput = {
    name: "bash", label: "Bash", description: "Run a bash command in the working directory. Output is capped at 200 lines or 50 KB.",
    promptSnippet: "bash: Execute bash commands (ls, grep, find, etc.)",
    parameters: Type.Object({ command: Type.String(), timeout: Type.Optional(Type.Number({ minimum: 0 })) }),
    execute: (_, input, signal) => new Promise((done, reject) => {
      const { command, timeout = 600 } = input as { command: string; timeout?: number };
      const child = spawn("bash", ["-c", command], { cwd, detached: true, stdio: ["ignore", "pipe", "pipe"] });
      let output = "";
      const collect = (chunk: Buffer) => { output += chunk.toString(); if (output.length > MAX_BYTES * 4) output = output.slice(-MAX_BYTES * 4); };
      child.stdout.on("data", collect);
      child.stderr.on("data", collect);
      const kill = () => { if (child.pid) { try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); } } };
      const abort = () => kill();
      signal?.addEventListener("abort", abort, { once: true });
      let timedOut = false;
      const timer = timeout ? setTimeout(() => { timedOut = true; kill(); }, timeout * 1000) : undefined;
      child.on("error", reject);
      child.on("close", code => {
        if (timer) clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        if (signal?.aborted) return reject(new Error("bash aborted"));
        if (timedOut) return reject(new Error(`bash timed out after ${timeout} seconds`));
        const { output: text, omitted } = bounded(output, 200, true);
        done(result(text + (omitted ? "\n[Output truncated.]" : "") + `\n[Exit code: ${code}]`));
      });
    }),
  };
  return [read, write, edit, bash];
}
