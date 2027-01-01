import React from "react";
import { renderToString } from "ink";
import { EditView, WriteView } from "./src/code-view.js";

const esc = (s: string) => s.replace(/\x1b/g, "\\e");

const longLine = `  const msg = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" + variable + 42;`;
const before = `const head = 0;\n${longLine}\nconst tail = 1;`;
const after = `const head = 0;\n${longLine.replace("42", "43")}\nconst tail = 1;`;

console.log("=== EditView long line, columns=40 ===");
console.log(esc(renderToString(<EditView path="a.ts" oldText={before} newText={after} done={false} expanded />, { columns: 40 })));

console.log("\n=== WriteView long line, columns=40 ===");
console.log(esc(renderToString(<WriteView path="a.ts" content={longLine} expanded />, { columns: 40 })));
