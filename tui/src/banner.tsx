import React from "react";
import { Box, Text } from "ink";

const gold = "#dfb65e";

const title = [
  "**    **                  **          ******              **",
  "***  ***   ****   ** ***             **        ****       **   ****",
  "** ** **  **  **  ***     **  *****  **       **  **   *****  **  **",
  "**    **  ******  **      **         **       **  **  **  **  ******",
  "**    **  **      **      **         **       **  **  **  **  **",
  "**    **   ****   **      **          ******   ****    *****   ****",
];

export function Banner({ cwd }: { cwd: string }) {
  return <Box flexDirection="column" alignItems="center" borderStyle="single" borderColor="gray" paddingX={2} paddingY={1} marginBottom={1}>
    <Box flexDirection="column">
      {title.map((line, index) => <Text key={index} bold color={gold}>{line}</Text>)}
    </Box>
    <Text color="gray">v0.1.0</Text>
    <Text> </Text>
    <Text color="gray">playground: {cwd}</Text>
  </Box>;
}
