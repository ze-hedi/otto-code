import React from "react";
import { renderToString } from "ink";
import { EditView, WriteView, diffLines as newDiffLines } from "./src/code-view.js";
import { EditView as OldEditView, WriteView as OldWriteView, diffLines as oldDiffLines, fullLines as newFullLines } from "./__old_code_view.js";
import { fullLines } from "./src/code-view.js";
import { Markdown } from "./src/markdown.js";
import { Markdown as OldMarkdown } from "./__old_markdown.js";

const ANSI = /\x1b\[[0-9;]*m/g;
const strip = (t: string) => t.replace(ANSI, "");
const esc = (s: string) => s.replace(/\x1b/g, "\\e");

let fails = 0;
const cmp = (name: string, a: string, b: string) => {
  if (a === b) { console.log(`PASS ${name}`); return; }
  fails++;
  console.log(`FAIL ${name}`);
  const al = a.split("\n"), bl = b.split("\n");
  for (let i = 0; i < Math.max(al.length, bl.length); i++) {
    if (al[i] !== bl[i]) {
      console.log(`  line ${i}:`);
      console.log(`    old: ${JSON.stringify(al[i])}`);
      console.log(`    new: ${JSON.stringify(bl[i])}`);
      break;
    }
  }
  console.log(`  lengths: ${al.length} vs ${bl.length}`);
};

// ---- EditView variants, compared on stripped output ----
const editCases: [string, string, string, string][] = [
  ["simple", "a.ts", "const a = 1;\nconst b = 2;\n", "const a = 1;\nconst b = 3;\n"],
  ["tabs+trailing", "a.ts", "\tconst a = 1;   \n\tconst b = 2;\t\n", "\tconst a = 1;   \n\tconst b = 9;\t\n"],
  ["crlf", "a.ts", "const a = 1;\r\nconst b = 2;\r\n", "const a = 1;\r\nconst b = 3;\r\n"],
  ["entities", "a.html", "<div a=\"&amp;\">&lt;b&gt;</div>\n", "<div a=\"&amp;\">&lt;c&gt;</div>\n"],
  ["unicode", "a.ts", "const s = \"héllo 🎉 日本語\";\nconst t = 2;\n", "const s = \"héllo 🎉 日本語\";\nconst t = 3;\n"],
  ["unknown ext", "a.unknown", "const a = 1;\n", "const a = 2;\n"],
  ["no path", "", "const a = 1;\n", "const a = 2;\n"],
  ["empty old", "a.ts", "", "const a = 1;\n"],
  ["empty new", "a.ts", "const a = 1;\n", ""],
  ["both empty", "a.ts", "", ""],
  ["25 lines (truncated)", "a.ts", Array.from({length:25},(_,i)=>`const a${i} = 1;`).join("\n"), Array.from({length:25},(_,i)=>`const a${i} = ${i===12?9:1};`).join("\n")],
  ["trailing newline diff", "a.ts", "a\nb\n", "a\nb\nc\n"],
  ["backslash EOL", "a.ts", "const a = \"x\\\n\";\n", "const a = \"y\\\n\";\n"],
];

for (const [name, path, oldText, newText] of editCases) {
  for (const done of [false, true]) {
    for (const expanded of [false, true]) {
      const cols = 80;
      const p = path === "" ? undefined : path;
      const n = strip(renderToString(<EditView path={p} oldText={oldText} newText={newText} done={done} expanded={expanded} />, { columns: cols }));
      const o = strip(renderToString(<OldEditView path={p} oldText={oldText} newText={newText} done={done} expanded={expanded} />, { columns: cols }));
      cmp(`EditView ${name} done=${done} expanded=${expanded}`, o, n);
    }
  }
}

// ---- WriteView ----
const writeCases: [string, string, string][] = [
  ["simple", "a.ts", "const a = 1;\nconst b = 2;\n"],
  ["entities", "a.html", "<div a=\"&amp;\">&lt;</div>\n"],
  ["unknown", "a.unknown", "const a = 1;\n"],
  ["empty", "a.ts", ""],
  ["single no newline", "a.ts", "const a = 1;"],
  ["trailing empty line", "a.ts", "const a = 1;\n\n"],
  ["tabs", "a.ts", "\t\tconst a = 1;   \n"],
  ["crlf", "a.ts", "const a = 1;\r\nconst b = 2;\r\n"],
  ["unicode", "a.ts", "const s = \"héllo 🎉\";\n"],
  ["15 lines truncated", "a.ts", Array.from({length:15},(_,i)=>`const a${i} = 1;`).join("\n")],
  ["crashy backslash", "a.ts", "const a = \"x\\\n\";\n"],
];
for (const [name, path, content] of writeCases) {
  for (const expanded of [false, true]) {
    const cols = 80;
    const n = strip(renderToString(<WriteView path={path} content={content} expanded={expanded} />, { columns: cols }));
    const o = strip(renderToString(<OldWriteView content={content} expanded={expanded} />, { columns: cols }));
    cmp(`WriteView ${name} expanded=${expanded}`, o, n);
  }
}

// ---- Markdown fences ----
const mdCases: [string, string][] = [
  ["ts fence", "```ts\nconst a = \"<x> & y\";\n```\n"],
  ["unknown fence", "```klingon\nconst a = 1;\n```\n"],
  ["no lang fence", "```\nlet x = 1;\n```\n"],
  ["info string", "```ts title=x\nconst a = 1;\n```\n"],
  ["entities", "```xml\n<div a=\"&amp;\">&lt;</div>\n```\n"],
  ["trailing blank in fence", "```ts\nconst a = 1;\n\n```\n"],
  ["partial fence", "text\n\n```ts\nconst a = 1;\nfunc"],
  ["indented fence", "  ```ts\n  const a = 1;\n  ```\n"],
];
for (const [name, doc] of mdCases) {
  for (const cols of [40, 80]) {
    const n = strip(renderToString(<Markdown>{doc}</Markdown>, { columns: cols }));
    const o = strip(renderToString(<OldMarkdown>{doc}</OldMarkdown>, { columns: cols }));
    cmp(`Markdown ${name} cols=${cols}`, o, n);
  }
}

// ---- diffLines + fullLines semantics ----
console.log("\ndiffLines parity:", JSON.stringify(newDiffLines("a\nb\nc", "a\nB\nc")) === JSON.stringify(oldDiffLines("a\nb\nc", "a\nB\nc")));
console.log("fullLines no path:", JSON.stringify(fullLines(undefined, "old", "new")));
console.log("fullLines missing file:", JSON.stringify(fullLines("/tmp/nope-xyz", "old", "new")));
console.log(fails === 0 ? "\nALL PARITY CHECKS PASS" : `\n${fails} PARITY FAILURES`);
