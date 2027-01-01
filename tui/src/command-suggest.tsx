import React, { memo } from "react";
import { Box, Text } from "ink";
import type { Command } from "./commands.js";

/** The label a row shows: the name plus its argument hint, as the completion would type it. */
function labelOf(command: Command): string {
  return `/${command.name}${command.args ? ` ${command.args}` : ""}`;
}

/**
 * The `/` dropdown above the input. Purely presentational: the host owns the window
 * (`start` and `size`), the highlight (`cursor`, an absolute index into `matches`) and the keys.
 */
export const CommandSuggest = memo(function CommandSuggest({ matches, cursor, start, size }: {
  matches: Command[];
  cursor: number;
  start: number;
  size: number;
}) {
  // Labels are padded across every match, so the descriptions line up even while the window scrolls.
  const width = Math.max(0, ...matches.map(command => labelOf(command).length));
  return <Box flexDirection="column" flexShrink={0} borderStyle="single" borderColor="gray" borderLeft={false} borderRight={false} paddingX={1}>
    {matches.slice(start, start + size).map((command, offset) => {
      const index = start + offset;
      return <Text key={command.name} wrap="truncate-end">
        {index === cursor ? <Text color="cyan">❯ </Text> : <Text>  </Text>}
        <Text bold color={index === cursor ? "cyan" : undefined}>{labelOf(command).padEnd(width)}</Text>
        <Text color="gray">  {command.description}</Text>
      </Text>;
    })}
    <Text color="gray">{matches.length > size ? `(${cursor + 1}/${matches.length}) · ` : ""}↑↓ choose · Tab complete · Enter run · Esc close</Text>
  </Box>;
});
