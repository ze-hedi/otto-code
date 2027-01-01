import React from "react";
import { renderToString } from "ink";
import { EditView, WriteView } from "./src/code-view.js";

const esc = (s: string) => s.replace(/\x1b/g, "\\e");
const ANSI = /\x1b\[[0-9;]*m/g;
const strip = (t: string) => t.replace(ANSI, "");

const oldText = ` * Block comment line 1
 * Block comment line 2
 *   OTHER`;
const newText = ` * Block comment line 1
 * Block comment line 2
 *   indented line`;

for (const done of [false, true]) {
  console.log(`\n=== EditView done=${done} path=/tmp/sample/big.ts expanded ===`);
  console.log(esc(renderToString(<EditView path="/tmp/sample/big.ts" oldText={oldText} newText={newText} done={done} expanded />, { columns: 60 })));
}

console.log("\n=== WriteView (whole file) ===");
const content = `/*\n * c1\n */\nconst tpl = \`a\nb \${x}\nc\`;\n`;
console.log(esc(renderToString(<WriteView path="x.ts" content={content} expanded />, { columns: 60 })));

console.log("\n=== EditView with language forced to undefined (baseline) ===");
console.log(esc(renderToString(<EditView path="x.unknown" oldText={oldText} newText={newText} done={false} expanded />, { columns: 60 })));
