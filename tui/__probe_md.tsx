import React from "react";
import { renderToString } from "ink";
import { Markdown } from "./src/markdown.js";

const esc = (s: string) => s.replace(/\x1b/g, "\\e");
const ANSI = /\x1b\[[0-9;]*m/g;
const strip = (t: string) => t.replace(ANSI, "");
const hasColor = (t: string) => /38;2;\d+;\d+;\d+m/.test(t);

const docs: Record<string,string> = {
  "ts fence": "```ts\nconst a = \"<x> & y\";\n// comment\n```\n",
  "ts title=x": "```ts title=greet\nconst a = 1;\n```\n",
  "unknown lang": "```klingon\nconst a = \"<x>\";\n```\n",
  "no lang": "```\nconst a = \"<x>\";\n```\n",
  "c++ fence": "```c++\nint main() { return 0; }\n```\n",
  "partial fence (streaming)": "Here is code:\n\n```ts\nconst a = \"<x> & y\";\nfunc",
  "partial fence no newline": "```ts",
  "nested entities": "```xml\n<div a=\"&amp;\">&lt;</div>\n```\n",
};

for (const [name, doc] of Object.entries(docs)) {
  const out = renderToString(<Markdown>{doc}</Markdown>, { columns: 80 });
  console.log(`\n--- ${name} | colored=${hasColor(out)}`);
  console.log(esc(out));
}
