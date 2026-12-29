import React from "react";
import { Box, Text } from "ink";
import { marked, type Token, type Tokens } from "marked";

function inline(tokens: Token[] | undefined): React.ReactNode {
  return tokens?.map((token, index) => {
    switch (token.type) {
      case "strong": return <Text key={index} bold>{inline(token.tokens)}</Text>;
      case "em": return <Text key={index} italic>{inline(token.tokens)}</Text>;
      case "codespan": return <Text key={index} color="cyan">{token.text}</Text>;
      case "link": return <Text key={index} underline>{inline(token.tokens)} ({token.href})</Text>;
      case "del": return <Text key={index} strikethrough>{inline(token.tokens)}</Text>;
      case "br": return <Text key={index}>{"\n"}</Text>;
      default: return <Text key={index}>{"text" in token ? String(token.text) : token.raw}</Text>;
    }
  });
}

export function Markdown({ children }: { children: string }) {
  const tokens = marked.lexer(children, { gfm: true });
  return <Box flexDirection="column">{tokens.map((token, index) => {
    switch (token.type) {
      case "heading": return <Text key={index} bold color="cyan">{inline(token.tokens)}</Text>;
      case "paragraph":
      case "text": return <Text key={index}>{inline(token.tokens) ?? token.text}</Text>;
      case "code": return <Box key={index} paddingLeft={1} borderStyle="single" borderColor="gray" flexDirection="column"><Text color="gray">{token.lang || "code"}</Text><Text>{token.text}</Text></Box>;
      case "list": return <Box key={index} flexDirection="column">{token.items.map((item: Tokens.ListItem, itemIndex: number) => <Box key={itemIndex} flexDirection="row"><Text color="gray">{token.ordered ? `${(Number(token.start) || 1) + itemIndex}. ` : "• "}</Text><Text>{inline(item.tokens?.flatMap(part => "tokens" in part ? part.tokens ?? [] : []) as Token[]) ?? item.text}</Text></Box>)}</Box>;
      case "blockquote": return <Box key={index} paddingLeft={1} borderStyle="single" borderColor="gray"><Text italic>{token.text}</Text></Box>;
      case "hr": return <Text key={index} color="gray">{"─".repeat(32)}</Text>;
      case "space": return <Text key={index}>{" "}</Text>;
      default: return <Text key={index}>{token.raw}</Text>;
    }
  })}</Box>;
}
