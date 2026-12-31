import React, { useMemo } from "react";
import { Box, Text, useWindowSize } from "ink";
import { marked, type Token, type Tokens } from "marked";
import { codeToAnsi, normalizeLanguage } from "./highlight.js";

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

/** Inline tokens as the plain text a terminal shows, for measuring. */
function plain(tokens: Token[] | undefined): string {
  return tokens?.map(token => "tokens" in token && token.tokens ? plain(token.tokens) + (token.type === "link" ? ` (${token.href})` : "")
    : "text" in token ? String(token.text) : token.raw).join("") ?? "";
}

/** Each column is as wide as its widest cell; the widest columns give way until the row fits in max. */
export function columnWidths(rows: string[][], max = Infinity): number[] {
  const widths = rows[0]?.map((_, column) => Math.max(1, ...rows.map(row => row[column]?.length ?? 0))) ?? [];
  const separators = 3 * Math.max(0, widths.length - 1);
  while (widths.reduce((sum, width) => sum + width, separators) > max) {
    const widest = widths.indexOf(Math.max(...widths));
    if (widths[widest] <= 3) break;
    widths[widest]--;
  }
  return widths;
}

const justify = { left: "flex-start", center: "center", right: "flex-end" } as const;

function Table({ token }: { token: Tokens.Table }) {
  const rows = [token.header, ...token.rows];
  // DECISION: leave a few columns for the chat's own indentation.
  const { columns } = useWindowSize();
  const widths = columnWidths(rows.map(row => row.map(cell => plain(cell.tokens))), columns - 4);
  // Cells wrap inside their column when the table had to shrink.
  const row = (cells: Tokens.TableCell[], bold = false) => <Box>{cells.map((cell, column) => <React.Fragment key={column}>
    {column > 0 && <Box flexShrink={0}><Text color="gray">{" │ "}</Text></Box>}
    <Box width={widths[column]} flexShrink={0} justifyContent={justify[token.align[column] ?? "left"]}><Text bold={bold}>{inline(cell.tokens)}</Text></Box>
  </React.Fragment>)}</Box>;
  return <Box flexDirection="column">
    {row(token.header, true)}
    <Text color="gray">{widths.map(width => "─".repeat(width)).join("─┼─")}</Text>
    {token.rows.map((cells, index) => <React.Fragment key={index}>{row(cells)}</React.Fragment>)}
  </Box>;
}

function CodeBlock({ lang, text }: { lang?: string; text: string }) {
  // Unknown fence types stay plain: no auto-detection.
  const body = useMemo(() => codeToAnsi(text, normalizeLanguage(lang)), [lang, text]);
  return <Box paddingLeft={1} borderStyle="single" borderColor="gray" flexDirection="column">
    <Text color="gray">{lang || "code"}</Text>
    <Text>{body}</Text>
  </Box>;
}

export function Markdown({ children }: { children: string }) {
  const tokens = useMemo(() => marked.lexer(children, { gfm: true }), [children]);
  return <Box flexDirection="column">{tokens.map((token, index) => {
    switch (token.type) {
      case "heading": return <Text key={index} bold color="cyan">{inline(token.tokens)}</Text>;
      case "paragraph":
      case "text": return <Text key={index}>{inline(token.tokens) ?? token.text}</Text>;
      case "code": return <CodeBlock key={index} lang={token.lang} text={token.text} />;
      case "list": return <Box key={index} flexDirection="column">{token.items.map((item: Tokens.ListItem, itemIndex: number) => <Box key={itemIndex} flexDirection="row"><Text color="gray">{token.ordered ? `${(Number(token.start) || 1) + itemIndex}. ` : "• "}</Text><Text>{inline(item.tokens?.flatMap(part => "tokens" in part ? part.tokens ?? [] : []) as Token[]) ?? item.text}</Text></Box>)}</Box>;
      case "blockquote": return <Box key={index} paddingLeft={1} borderStyle="single" borderColor="gray"><Text italic>{token.text}</Text></Box>;
      case "table": return <Table key={index} token={token as Tokens.Table} />;
      case "hr": return <Text key={index} color="gray">{"─".repeat(32)}</Text>;
      case "space": return <Text key={index}>{" "}</Text>;
      default: return <Text key={index}>{token.raw}</Text>;
    }
  })}</Box>;
}
