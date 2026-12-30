import React from "react";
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

function More({ hidden }: { hidden: number }) {
  return hidden > 0 ? <Text color="gray">… {hidden} more lines (Tab+Enter or click to show all)</Text> : null;
}

export function EditView({ oldText, newText, expanded }: { oldText: string; newText: string; expanded: boolean }) {
  const lines = diffLines(oldText, newText);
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
