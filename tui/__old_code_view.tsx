import React, { useMemo } from "react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Box, Text } from "ink";

const PREVIEW_LINES = 10;

type DiffLine = { sign: " " | "-" | "+"; text: string };

// Line diff between oldText and newText: shared head/tail lines are context, the middle is changed.
export function diffLines(oldText: string, newText: string): DiffLine[] {
  const before = oldText.split("\n");
  const after = newText.split("\n");
  let head = 0;
  while (head < before.length && head < after.length && before[head] === after[head]) head++;
  let tail = 0;
  while (tail < before.length - head && tail < after.length - head
    && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++;
  return [
    ...before.slice(0, head).map(text => ({ sign: " " as const, text })),
    ...before.slice(head, before.length - tail).map(text => ({ sign: "-" as const, text })),
    ...after.slice(head, after.length - tail).map(text => ({ sign: "+" as const, text })),
    ...before.slice(before.length - tail).map(text => ({ sign: " " as const, text })),
  ];
}

// The edit tool only gets the changed fragment; widen it to whole lines using the edited file.
// Falls back to the fragment if the file can't be read or no longer contains newText.
export function fullLines(path: string | undefined, oldText: string, newText: string): [string, string] {
  try {
    const content = readFileSync(resolve(path ?? ""), "utf8");
    const at = content.indexOf(newText);
    if (!path || at < 0) return [oldText, newText];
    const end = content.indexOf("\n", at + newText.length);
    const prefix = content.slice(content.lastIndexOf("\n", at - 1) + 1, at);
    const suffix = content.slice(at + newText.length, end < 0 ? undefined : end);
    return [prefix + oldText + suffix, prefix + newText + suffix];
  } catch {
    return [oldText, newText];
  }
}

function More({ hidden }: { hidden: number }) {
  return hidden > 0 ? <Text color="gray">… {hidden} more lines (Tab+Enter or click to show all)</Text> : null;
}

export function EditView({ path, oldText, newText, done, expanded }: { path?: string; oldText: string; newText: string; done: boolean; expanded: boolean }) {
  // Read once the edit has landed; memoized so later edits to the file don't change this view.
  const [before, after] = useMemo(() => done ? fullLines(path, oldText, newText) : [oldText, newText], [done]);
  const lines = diffLines(before, after);
  const shown = expanded ? lines : lines.slice(0, PREVIEW_LINES * 2);
  return <Box flexDirection="column" borderStyle="single" borderColor="gray" borderLeft={false} borderRight={false}>
    {shown.map((line, index) => line.sign === " "
      ? <Text key={index} color="gray">  {line.text}</Text>
      : <Text key={index} color={line.sign === "-" ? "red" : "green"} backgroundColor={line.sign === "-" ? "#3c1618" : "#16361f"}>
          {line.sign} {line.text}
        </Text>)}
    <More hidden={lines.length - shown.length} />
  </Box>;
}

export function WriteView({ content, expanded }: { content: string; expanded: boolean }) {
  const lines = content.split("\n");
  const shown = expanded ? lines : lines.slice(0, PREVIEW_LINES);
  const width = String(lines.length).length;
  return <Box flexDirection="column" borderStyle="single" borderColor="gray" borderLeft={false} borderRight={false}>
    {shown.map((text, index) => <Text key={index}><Text color="gray">{String(index + 1).padStart(width)} </Text>{text}</Text>)}
    <More hidden={lines.length - shown.length} />
  </Box>;
}
