import React from "react";
import { Box, Text } from "ink";

const gold = "#dfb65e";
const teal = "#3aa0b0";

// Each row is a list of [color, text] segments; "" is bold default.
type Segment = [string, string];

const logo: [string, string, string][] = [
  ["        ", "         *******", "  **    **                   **    **    **"],
  ["        ", "     *****      ", "  ***  ***                         **"],
  ["        ", "   ***    ******", "  ********   *****   ** ***  **  ******  **   *****"],
  ["        ", "  **   ****     ", "  ** ** **  **   **  *****   **    **    **  **   **"],
  ["****    ", " **   **     ***", "  **    **  *******  ***     **    **    **   ****"],
  ["******  ", "**   **    ***  ", "  **    **  **       **      **    **    **     ****"],
  ["******* ", "**  **    **    ", "  **    **  **   **  **      **    **    **  **   **"],
  ["******* ", "**  **    **  **", "  **    **   *****   **      **     ***  **   *****"],
];
const metris = logo.map(([left, mark, word]): Segment[] => [[gold, left], [teal, mark], ["", word]]);

const rows: Segment[][] = metris;

export function Banner({ cwd }: { cwd: string }) {
  return <Box flexDirection="column" alignItems="center" borderStyle="single" borderColor="gray" paddingX={2} paddingY={1} marginBottom={1}>
    <Text><Text bold color={gold}>OTTO</Text><Text bold> code</Text><Text color="gray"> by</Text></Text>
    <Text> </Text>
    <Box flexDirection="column">
    {rows.map((row, index) => <Text key={index}>
      {row.map(([color, text], i) => <Text key={i} bold={color !== teal} color={color || undefined}>{text}</Text>)}
    </Text>)}
    </Box>
    <Text> </Text>
    <Text color="gray">playground: {cwd}</Text>
  </Box>;
}
